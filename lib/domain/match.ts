import type {
  Bid,
  CheckResult,
  CheckStatus,
  CompanySize,
  ContractMethod,
  Declaration,
  GeneralClause,
  MatchResult,
  Profile,
  Requirement,
  Verdict,
} from "./types";
import { formatWon, isoLocal, kstParts } from "./format";
import { manualKind } from "./paperwork";
import { checkDirectProduction } from "./products";
import { FORMER_GWANGJU, cleanDistrict, isDistrictOf, regionsWithDistrict } from "./districts";

// Deterministic eligibility engine.
// Every requirement resolves to pass / fail / unknown with a one-line reason.
// Any fail → 참여불가, any unknown → 확인필요, otherwise 참여가능.
// Nothing here guesses: when the profile lacks the fact, the answer is unknown,
// and a notice whose attachments were not read can never be 참여가능.
// Notes keep variable values in parentheses so Korean particles stay correct.

const CREDIT_ORDER = [
  "AAA", "AA+", "AA0", "AA-", "A+", "A0", "A-",
  "BBB+", "BBB0", "BBB-", "BB+", "BB0", "BB-",
  "B+", "B0", "B-", "CCC+", "CCC0", "CCC-", "CC", "C", "D",
];

export const CREDIT_GRADES: readonly string[] = CREDIT_ORDER;

/** 시·도 the profile can choose from (전남광주통합특별시: 2026-07-01). */
export const REGIONS = [
  "서울", "부산", "대구", "인천", "대전", "울산", "세종", "경기",
  "강원", "충북", "충남", "전북", "전남광주", "경북", "경남", "제주",
];

/** Full name for display, e.g. in the profile form. */
export function regionLabel(region: string): string {
  return region === "전남광주" ? "전남광주통합특별시" : region;
}

// Official and common spellings of each 시·도 → the short name in REGIONS.
// Exact matches only: "광주시"(경기) or "고성군" must stay city-level. The
// former 광주광역시 / 전라남도 are deliberately not mapped, since a notice
// restricted to one of them is narrower than 전남광주 (provinceOf places
// them inside it instead).
const REGION_ALIASES: { [name: string]: string } = {
  서울특별시: "서울", 서울시: "서울",
  부산광역시: "부산", 부산시: "부산",
  대구광역시: "대구", 대구시: "대구",
  인천광역시: "인천", 인천시: "인천",
  대전광역시: "대전", 대전시: "대전",
  울산광역시: "울산", 울산시: "울산",
  세종특별자치시: "세종", 세종시: "세종",
  경기도: "경기",
  강원도: "강원", 강원특별자치도: "강원",
  충청북도: "충북",
  충청남도: "충남",
  전라북도: "전북", 전북특별자치도: "전북",
  전남광주통합특별시: "전남광주",
  경상북도: "경북",
  경상남도: "경남",
  제주도: "제주", 제주특별자치도: "제주",
};

/** The REGIONS entry a 시·도 name refers to, or null for anything else (시·군·구, unknown names). */
export function regionOf(name: string): string | null {
  const n = name.trim().replace(/\s+/g, "");
  if (REGIONS.includes(n)) return n;
  return REGION_ALIASES[n] ?? null;
}

// The former halves of 전남광주통합특별시 (official and short names). Each is
// narrower than 전남광주 but lies inside it.
export const JEONNAM_GWANGJU_PARTS: ReadonlySet<string> = new Set(["광주광역시", "광주", "전라남도", "전남"]);

/**
 * The REGIONS entry (시·도) a 참가 가능 지역 value lies in, or null when it
 * cannot be told. A 시·도 name gives itself; a finer value gives the 시·도
 * its first word names ("충청북도 청주시" → 충북, "전남광주통합특별시 북구" →
 * 전남광주). The former 광주광역시 / 전라남도, alone or as that first word,
 * lie in 전남광주. A bare 시·군 name ("수원시", "광주시") gives null.
 */
export function provinceOf(name: string): string | null {
  const whole = regionOf(name);
  if (whole) return whole;
  const words = name.trim().split(/\s+/);
  if (JEONNAM_GWANGJU_PARTS.has(words.join(""))) return "전남광주";
  if (words.length < 2) return null;
  return regionOf(words[0]) ?? (JEONNAM_GWANGJU_PARTS.has(words[0]) ? "전남광주" : null);
}

/** Whether a list names both former halves, i.e. the whole of 전남광주 (as the collector joins them). */
function coversJeonnamGwangju(allowed: readonly string[]): boolean {
  const names = allowed.map((a) => a.replace(/\s+/g, ""));
  return names.some((n) => n === "광주광역시" || n === "광주") && names.some((n) => n === "전라남도" || n === "전남");
}

export const SIZE_LABEL: { [K in CompanySize]: string } = {
  micro: "소상공인",
  small: "소기업",
  medium: "중기업",
  large: "중견·대기업",
};

/** Every 공통 조항 (GeneralClause), for validating stored and extracted rules. */
export const GENERAL_CLAUSES = ["registration", "disqualification", "conglomerate", "jointBanned", "swBusiness"] as const satisfies readonly GeneralClause[];

/** 공통 조항 a company confirms once in its profile, in form order. */
export const DECLARATIONS = ["registration", "disqualification", "conglomerate"] as const satisfies readonly Declaration[];

/** The profile checkbox sentence for each declaration. */
export const DECLARATION_LABEL: { [K in Declaration]: string } = {
  registration: "나라장터(조달청) 입찰참가자격 등록을 마쳤습니다.",
  disqualification: "부정당업자 입찰참가자격 제한 기간이 아니며, 최근 2년 안에 조세포탈 등으로 유죄판결이 확정된 적도 없습니다.",
  conglomerate:
    "대기업·중견기업이 아니며, 상호출자제한기업집단 소속이 아니고, 중소기업이 아닌 기업(대기업·중견기업)과 지배·종속 관계도 없습니다.",
};

/** Short name of each declaration, for check notes. */
export const DECLARATION_SHORT: { [K in Declaration]: string } = {
  registration: "입찰참가자격 등록",
  disqualification: "입찰 참가 제한 사유 없음",
  conglomerate: "대기업·중견기업·상호출자제한기업집단 아님",
};

/**
 * Whether the profile's declaration settles a 공통 조항. The conglomerate one
 * counts only for a 중소기업: SW-sector 대기업 limits often bar 중견기업 too, and
 * the profile cannot tell 중견 from 대기업.
 */
export function declarationApplies(profile: Pick<Profile, "size" | "declarations">, d: Declaration): boolean {
  // Profiles stored before declarations existed have none.
  if (!(profile.declarations ?? []).includes(d)) return false;
  return d !== "conglomerate" || profile.size !== "large";
}

/** 소프트웨어사업자(컴퓨터관련서비스사업): holding it is the 소프트웨어사업자 신고. */
const SW_BUSINESS_CODE = "1468";

export const METHOD_LABEL: { [K in ContractMethod]: string } = {
  negotiation: "협상에 의한 계약",
  qualification: "적격심사",
  other: "기타 계약방법",
};

export const METHOD_SHORT: { [K in ContractMethod]: string } = {
  negotiation: "협상",
  qualification: "적격심사",
  other: "기타",
};

// ---- requirements that the engine adds itself --------------------------------

const ATTACHMENTS_PENDING: Requirement = {
  id: "attachments-status",
  title: "첨부 문서 참가자격",
  rule: { type: "manual", reason: "첨부 문서의 참가자격 확인 필요" },
  source: { kind: "attachment", label: "첨부 문서", quote: "첨부 문서 분석 전입니다." },
};

const ATTACHMENTS_UNREAD: Requirement = {
  id: "attachments-status",
  title: "첨부 문서 참가자격",
  rule: { type: "manual", reason: "첨부 문서를 자동으로 읽지 못함" },
  source: {
    kind: "attachment",
    label: "첨부 문서",
    quote: "첨부 문서를 자동으로 읽지 못했습니다. 공고 원문의 참가자격을 직접 확인하세요.",
  },
};

const NO_REQUIREMENTS: Requirement = {
  id: "requirements-missing",
  title: "참가자격",
  rule: { type: "manual", reason: "참가자격 정보가 없어 판단할 수 없음" },
  source: { kind: "api", label: "공고 데이터", quote: "수집된 참가자격 항목이 없습니다." },
};

/**
 * The requirements the verdict is computed from: the notice's own, plus an
 * unknown item while the attachments have not been read (or could not be).
 */
export function effectiveRequirements(bid: Bid): Requirement[] {
  const list = [...bid.requirements];
  switch (bid.requirementsStatus) {
    case "pending":
    case "api_only":
      list.push(ATTACHMENTS_PENDING);
      break;
    case "failed":
    case "unsupported":
      list.push(ATTACHMENTS_UNREAD);
      break;
    case "extracted":
      break;
  }
  if (list.length === 0) list.push(NO_REQUIREMENTS);
  return list;
}

// ---- 참가 가능 지역 -------------------------------------------------------------

/** Where one 참가 가능 지역 value puts the company: inside, outside, or cannot tell (with why). */
type Place = { kind: "in" } | { kind: "out" } | { kind: "maybe"; why: "noDistrict" | "subDistrict" | "unclear" };

const IN: Place = { kind: "in" };
const OUT: Place = { kind: "out" };
const maybe = (why: "noDistrict" | "subDistrict" | "unclear"): Place => ({ kind: "maybe", why });

const GWANGJU_HALF = new Set(["광주광역시", "광주"]);
const JEONNAM_HALF = new Set(["전라남도", "전남"]);

/**
 * One value of 참가 가능 지역 against the company's 시·도 (`region`) and
 * 시·군·구 (`district`, "" when not given). Values come as the collector and
 * extractor write them: a 시·도 ("경기", "서울특별시"), one former half of
 * 전남광주 ("광주광역시"), a 시·군·구 under its 시·도 ("경기도 부천시",
 * "전남광주통합특별시 북구"), possibly with a 일반구 after it ("전북특별자치도
 * 전주시 완산구"), or a bare 시·군·구 ("부천시").
 */
function placeOf(value: string, region: string, district: string): Place {
  const name = value.trim();
  const short = regionOf(name);
  if (short) return short === region ? IN : OUT;

  const words = name.split(/\s+/).filter(Boolean);
  const joined = words.join("");
  // One former half of 전남광주: the company's 시·군·구 says which half it is in.
  const gwangju = GWANGJU_HALF.has(joined);
  if (gwangju || JEONNAM_HALF.has(joined)) {
    if (region !== "전남광주") return OUT;
    if (!district) return maybe("noDistrict");
    return FORMER_GWANGJU.includes(district) === gwangju ? IN : OUT;
  }

  const province = words.length >= 2 ? provinceOf(name) : null;
  if (province) {
    if (province !== region) return OUT;
    const [, sigungu, ...rest] = words;
    if (!isDistrictOf(region, sigungu)) return maybe("unclear"); // a name not in the official list
    if (!district) return maybe("noDistrict");
    if (sigungu !== district) return OUT;
    // A 일반구 ("전주시 완산구"): the profile names the 시 only.
    return rest.length > 0 ? maybe("subDistrict") : IN;
  }

  // A bare 시·군·구, or a value whose 시·도 cannot be told.
  if (words.length !== 1) return maybe("unclear");
  const regions = regionsWithDistrict(joined);
  if (regions.length === 0) return maybe("unclear");
  if (!regions.includes(region)) return OUT;
  if (!district) return maybe("noDistrict");
  if (joined !== district) return OUT;
  // "중구" or "고성군" names a 시·군·구 in more than one 시·도.
  return regions.length === 1 ? IN : maybe("unclear");
}

/**
 * 참가 가능 지역 (a list): 참여가능 when any value admits the company,
 * 확인필요 when one might and the profile cannot tell, otherwise 참여불가.
 * The 시·군·구 counts only when it belongs to the profile's 시·도.
 */
function checkRegion(
  values: readonly string[],
  profile: Profile,
  result: (status: CheckStatus, note: string) => CheckResult,
): CheckResult {
  const allowed = values.map((a) => regionOf(a) ?? a.trim());
  if (allowed.includes("전국")) return result("pass", "지역 제한 없음(전국)");
  const region = profile.region;
  if (!region) return result("unknown", "본사 소재지가 입력되지 않음");
  if (allowed.includes(region) || (region === "전남광주" && coversJeonnamGwangju(allowed))) {
    return result("pass", `본사 소재지(${region})가 참가 가능 지역에 포함`);
  }
  const district = cleanDistrict(region, profile.district);
  const places = allowed.map((a) => ({ value: a, place: placeOf(a, region, district) }));
  const where = district ? `${region} ${district}` : region;
  if (places.some((p) => p.place.kind === "in")) return result("pass", `본사 소재지(${where})가 참가 가능 지역에 포함`);

  const why = (w: string) => places.filter((p) => p.place.kind === "maybe" && p.place.why === w).map((p) => p.value);
  const noDistrict = why("noDistrict");
  if (noDistrict.length > 0) {
    return result(
      "unknown",
      `본사 시·도(${region})의 일부 지역만 참가 가능(${noDistrict.join(", ")}). 프로필에 본사 시·군·구를 입력하면 판정`,
    );
  }
  const sub = why("subDistrict");
  if (sub.length > 0) {
    return result("unknown", `구 단위 지역 제한(${sub.join(", ")}). 본점 소재 구를 확인`);
  }
  if (why("unclear").length > 0) {
    return result("unknown", `시·군 단위 지역 제한(${allowed.join(", ")}). 본점 소재 시·군을 확인`);
  }
  return result("fail", `본사 소재지(${where})가 참가 가능 지역(${allowed.join(", ")})에 없음`);
}

// ---- checks -------------------------------------------------------------------

interface Ctx {
  /** KST date, YYYY-MM-DD */
  today: string;
  /** KST date of the bid deadline, YYYY-MM-DD */
  due: string;
  year: number;
}

function checkRequirement(req: Requirement, profile: Profile, ctx: Ctx): CheckResult {
  const rule = req.rule;
  const result = (status: CheckStatus, note: string): CheckResult => ({ requirement: req, status, note });
  const pass = (note: string) => result("pass", note);
  const fail = (note: string) => result("fail", note);
  const unknown = (note: string) => result("unknown", note);

  switch (rule.type) {
    case "license": {
      const held = profile.licenses.find((l) => rule.anyOf.includes(l.code));
      return held
        ? pass(`${held.name} [${held.code}] 등록 업종으로 충족`)
        : fail(`요구 업종(${req.source.quote})을 등록하지 않음`);
    }
    case "licenseCheck": {
      const missing = rule.codes.filter((c) => !profile.licenses.some((l) => l.code === c));
      if (missing.length === 0) return pass(`나열된 업종(${rule.codes.join(", ")})을 모두 등록함`);
      return unknown(`미등록 업종(${missing.join(", ")}). ${rule.reason}`);
    }
    case "region": {
      if (rule.allowed === "nationwide") return pass("지역 제한 없음(전국)");
      return checkRegion(rule.allowed, profile, result);
    }
    case "companySize": {
      return rule.allowed.includes(profile.size)
        ? pass(`기업 규모(${SIZE_LABEL[profile.size]})가 ${req.title} 요건 충족`)
        : fail(`${req.title} 대상이 아님(현재 ${SIZE_LABEL[profile.size]})`);
    }
    case "directProduction": {
      const { status, note } = checkDirectProduction(rule.product, profile.directProduction, ctx);
      return result(status, note);
    }
    case "record": {
      if (profile.records.length === 0) return unknown("프로필에 수행 실적이 없어 판단할 수 없음");
      const kw = new Set(rule.keywords.map((k) => k.toLowerCase()));
      const matching = profile.records.filter(
        (r) => ctx.year - r.year <= rule.withinYears && r.keywords.some((k) => kw.has(k.toLowerCase())),
      );
      type Rec = (typeof matching)[number];
      const largest = (list: Rec[]) =>
        list.reduce<Rec | undefined>((m, r) => (!m || r.amount > m.amount ? r : m), undefined);
      const qualifying = matching.filter((r) => r.amount >= rule.minAmount);
      // A record completed exactly `withinYears` ago may or may not count:
      // the profile stores only the year, so that case stays unknown.
      const inside = largest(qualifying.filter((r) => ctx.year - r.year < rule.withinYears));
      if (inside) {
        const basis = rule.minAmount > 0 ? `기준(${formatWon(rule.minAmount)}) 이상` : "기준 충족";
        return pass(`'${inside.title}'(${formatWon(inside.amount)}) 실적이 ${basis}`);
      }
      const edge = largest(qualifying);
      if (edge) return unknown(`'${edge.title}'(${edge.year}년) 실적이 기간 경계에 있음. 완료 월 확인`);
      const top = largest(matching);
      if (top) {
        return unknown(
          `유사 실적(최대 ${formatWon(top.amount)})이 기준(${formatWon(rule.minAmount)})에 못 미침. 합산 인정 여부를 공고문에서 확인`,
        );
      }
      return unknown(`최근 ${rule.withinYears}년 유사 실적을 찾지 못함. 실적 인정 범위를 공고문에서 확인`);
    }
    case "credit": {
      const have = CREDIT_ORDER.indexOf(profile.creditGrade);
      const need = CREDIT_ORDER.indexOf(rule.minGrade);
      if (have < 0) return unknown("프로필에 신용평가등급이 없음");
      if (need < 0) return unknown(`신용평가등급 기준(${rule.minGrade})을 해석하지 못함. 공고문에서 확인`);
      return have <= need
        ? pass(`신용평가등급 ${profile.creditGrade}, 기준(${rule.minGrade} 이상) 충족`)
        : fail(`신용평가등급 ${profile.creditGrade}, 기준(${rule.minGrade} 이상)에 미달`);
    }
    case "general": {
      const clause = rule.clause;
      if (clause === "jointBanned") return pass("공동수급 불가: 단독으로 참여하면 해당 없음");
      if (clause === "swBusiness") {
        const sw = profile.licenses.find((l) => l.code === SW_BUSINESS_CODE || l.name.includes("소프트웨어사업자"));
        return sw
          ? pass(`등록 업종(${sw.name} [${sw.code}])으로 소프트웨어사업자 신고 확인`)
          : unknown("등록 업종에 소프트웨어사업자가 없음. 소프트웨어사업자 신고 여부 확인");
      }
      if (clause === "conglomerate" && profile.size === "large") {
        return unknown(`기업 규모(${SIZE_LABEL.large})로는 대기업 참여 제한 해당 여부를 판단할 수 없음. 공고문의 제한 대상 확인`);
      }
      return declarationApplies(profile, clause)
        ? pass(`회사 프로필에서 확인함(${DECLARATION_SHORT[clause]})`)
        : unknown(`공통 참가자격 확인 필요(${DECLARATION_SHORT[clause]}). 회사 프로필에서 한 번 체크하면 모든 공고에 적용`);
    }
    case "manual":
      return unknown(rule.reason);
  }
}

function overall(checks: CheckResult[]): Verdict {
  if (checks.some((c) => c.status === "fail")) return "no";
  if (checks.some((c) => c.status === "unknown")) return "check";
  return "go";
}

function fitScore(bid: Bid, profile: Profile): { fit: number; reasons: string[] } {
  const reasons: string[] = [];
  const interests = new Set(profile.interests.map((s) => s.toLowerCase()));
  const hits = bid.keywords.filter((k) => interests.has(k.toLowerCase()));
  let fit = 30 + Math.min(hits.length, 4) * 12;
  if (hits.length) reasons.push(`관심 키워드 ${hits.slice(0, 3).join(", ")}`);

  // An unpublished 추정가격 neither helps nor hurts.
  if (bid.estPrice !== null) {
    if (bid.estPrice >= profile.amountMin && bid.estPrice <= profile.amountMax) {
      fit += 12;
      reasons.push("희망 금액대");
    } else {
      fit -= 10;
    }
  }

  if (profile.records.some((r) => r.agency === bid.agency)) {
    fit += 10;
    reasons.push("같은 기관 수행 이력");
  }
  return { fit: Math.max(5, Math.min(99, fit)), reasons };
}

/**
 * Pledges and evaluation-only items leave the verdict (paperwork.ts). If that
 * leaves nothing to check, the notice stays 확인필요 rather than 참여가능.
 */
function sortRequirements(list: Requirement[]): { counted: Requirement[]; paperwork: Requirement[]; asides: Requirement[] } {
  const counted: Requirement[] = [];
  const paperwork: Requirement[] = [];
  const asides: Requirement[] = [];
  for (const r of list) {
    const kind = manualKind(r);
    if (kind === "pledge") paperwork.push(r);
    else if (kind === "notRequirement") asides.push(r);
    else counted.push(r);
  }
  if (counted.length === 0) counted.push(NO_REQUIREMENTS);
  return { counted, paperwork, asides };
}

/** Match one notice against the profile. `now` decides "today" (KST) for expiry checks. */
export function matchBid(bid: Bid, profile: Profile, now: Date = new Date()): MatchResult {
  const ctx: Ctx = { today: isoLocal(now), due: isoLocal(bid.closeAt), year: kstParts(now).year };
  const title = bid.title.toLowerCase();
  const excluded = profile.excludes.find((x) => x.trim() && title.includes(x.trim().toLowerCase()));
  const { counted, paperwork, asides } = sortRequirements(effectiveRequirements(bid));
  const checks = counted.map((r) => {
    const c = checkRequirement(r, profile, ctx);
    return manualKind(r) === "document" ? { ...c, document: true } : c;
  });
  const { fit, reasons } = fitScore(bid, profile);
  return { bid, verdict: overall(checks), checks, fit, fitReasons: reasons, excludedBy: excluded, paperwork, asides };
}

const VERDICT_ORDER: { [K in Verdict]: number } = { go: 0, check: 1, no: 2 };

const closeTime = (b: Bid) => {
  const t = Date.parse(b.closeAt);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/** Verdict first, then the nearest deadline, then the best fit. */
export function sortMatches(list: MatchResult[]): MatchResult[] {
  return [...list].sort(
    (a, b) =>
      VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || closeTime(a.bid) - closeTime(b.bid) || b.fit - a.fit,
  );
}

/** Every bid, matched; excluded ones are kept and flagged. */
export function matchEvery(bids: Bid[], profile: Profile, now: Date = new Date()): MatchResult[] {
  return sortMatches(bids.map((b) => matchBid(b, profile, now)));
}

/** The feed: excluded bids removed. */
export function matchAll(bids: Bid[], profile: Profile, now: Date = new Date()): MatchResult[] {
  return matchEvery(bids, profile, now).filter((m) => !m.excludedBy);
}

export const VERDICT_LABEL: { [K in Verdict]: string } = {
  go: "참여가능",
  check: "확인필요",
  no: "참여불가",
};

export const STATUS_LABEL = { pass: "충족", fail: "미충족", unknown: "확인필요" } as const;
