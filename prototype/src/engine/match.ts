import type {
  Bid,
  CheckResult,
  CompanySize,
  MatchResult,
  Profile,
  Requirement,
  Verdict,
} from "./types";
import { dateFromOffset, formatWon, isoLocal } from "./format";

// Deterministic eligibility engine.
// Every requirement resolves to pass / fail / unknown with a one-line reason.
// Any fail → 참여불가, any unknown → 확인필요, otherwise 참여가능.
// Nothing here guesses: when the profile lacks the fact, the answer is unknown.
// Notes keep variable values in parentheses so Korean particles stay correct.

const CREDIT_ORDER = [
  "AAA", "AA+", "AA0", "AA-", "A+", "A0", "A-",
  "BBB+", "BBB0", "BBB-", "BB+", "BB0", "BB-",
  "B+", "B0", "B-", "CCC+", "CCC0", "CCC-", "CC", "C", "D",
];

export const CREDIT_GRADES = CREDIT_ORDER;

/** 시·도 the profile can choose from (전남광주통합특별시: 2026-07-01). */
export const REGIONS = [
  "서울", "부산", "대구", "인천", "대전", "울산", "세종", "경기",
  "강원", "충북", "충남", "전북", "전남광주", "경북", "경남", "제주",
];

export const SIZE_LABEL: { [K in CompanySize]: string } = {
  micro: "소상공인",
  small: "소기업",
  medium: "중기업",
  large: "중견·대기업",
};

const dotted = (iso: string) => iso.replaceAll("-", ".");

interface Ctx {
  today: string;
  due: string;
  year: number;
}

function checkRequirement(req: Requirement, profile: Profile, ctx: Ctx): CheckResult {
  const rule = req.rule;
  const pass = (note: string): CheckResult => ({ requirement: req, status: "pass", note });
  const fail = (note: string): CheckResult => ({ requirement: req, status: "fail", note });
  const unknown = (note: string): CheckResult => ({ requirement: req, status: "unknown", note });

  switch (rule.type) {
    case "license": {
      const held = profile.licenses.find((l) => rule.anyOf.includes(l.code));
      return held
        ? pass(`${held.name} [${held.code}] 등록 업종으로 충족`)
        : fail(`요구 업종(${req.source.quote})을 등록하지 않음`);
    }
    case "region": {
      if (rule.allowed === "nationwide") return pass("지역 제한 없음(전국)");
      if (!profile.region) return unknown("본사 소재지가 입력되지 않음");
      if (rule.allowed.includes(profile.region)) {
        return pass(`본사 소재지(${profile.region})가 참가 가능 지역에 포함`);
      }
      // 시·군 단위 제한은 시·도만 아는 프로필로 판단할 수 없다.
      if (!rule.allowed.some((a) => REGIONS.includes(a))) {
        return unknown(`시·군 단위 지역 제한(${rule.allowed.join(", ")}). 본점 소재 시·군을 확인`);
      }
      return fail(`본사 소재지(${profile.region})가 참가 가능 지역(${rule.allowed.join(", ")})에 없음`);
    }
    case "companySize": {
      return rule.allowed.includes(profile.size)
        ? pass(`기업 규모(${SIZE_LABEL[profile.size]})가 ${req.title} 요건 충족`)
        : fail(`${req.title} 대상이 아님(현재 ${SIZE_LABEL[profile.size]})`);
    }
    case "directProduction": {
      const cert = profile.directProduction.find((d) => d.product === rule.product);
      if (!cert) return fail(`직접생산확인 증명서(${rule.product}) 없음`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cert.validUntil)) return unknown("직접생산확인 유효기간이 입력되지 않음");
      if (cert.validUntil < ctx.today) return fail(`직접생산확인 유효기간 만료(${dotted(cert.validUntil)})`);
      if (cert.validUntil < ctx.due) {
        return unknown(`입찰 마감(${dotted(ctx.due)}) 전에 유효기간 만료(${dotted(cert.validUntil)}). 갱신 여부 확인`);
      }
      return pass(`직접생산확인 유효(~${dotted(cert.validUntil)})`);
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
          `유사 실적 최대 ${formatWon(top.amount)}로 기준(${formatWon(rule.minAmount)})에 못 미침. 합산 인정 여부를 공고문에서 확인`,
        );
      }
      return unknown(`최근 ${rule.withinYears}년 유사 실적을 찾지 못함. 실적 인정 범위를 공고문에서 확인`);
    }
    case "credit": {
      const have = CREDIT_ORDER.indexOf(profile.creditGrade);
      const need = CREDIT_ORDER.indexOf(rule.minGrade);
      if (have < 0) return unknown("프로필에 신용평가등급이 없음");
      return have <= need
        ? pass(`신용평가등급 ${profile.creditGrade}, 기준(${rule.minGrade} 이상) 충족`)
        : fail(`신용평가등급 ${profile.creditGrade}, 기준(${rule.minGrade} 이상)에 미달`);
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

  if (bid.estPrice >= profile.amountMin && bid.estPrice <= profile.amountMax) {
    fit += 12;
    reasons.push("희망 금액대");
  } else {
    fit -= 10;
  }

  if (profile.records.some((r) => r.agency === bid.agency)) {
    fit += 10;
    reasons.push("같은 기관 수행 이력");
  }
  return { fit: Math.max(5, Math.min(99, fit)), reasons };
}

export function matchBid(bid: Bid, profile: Profile): MatchResult {
  const now = new Date();
  const ctx: Ctx = { today: isoLocal(now), due: isoLocal(dateFromOffset(bid.closeOffset)), year: now.getFullYear() };
  const title = bid.title.toLowerCase();
  const excluded = profile.excludes.find((x) => x.trim() && title.includes(x.trim().toLowerCase()));
  const checks = bid.requirements.map((r) => checkRequirement(r, profile, ctx));
  const { fit, reasons } = fitScore(bid, profile);
  return { bid, verdict: overall(checks), checks, fit, fitReasons: reasons, excludedBy: excluded };
}

const VERDICT_ORDER: { [K in Verdict]: number } = { go: 0, check: 1, no: 2 };

export function sortMatches(list: MatchResult[]): MatchResult[] {
  return [...list].sort(
    (a, b) =>
      VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || a.bid.closeOffset - b.bid.closeOffset || b.fit - a.fit,
  );
}

/** Every bid, matched; excluded ones are kept and flagged. */
export function matchEvery(bids: Bid[], profile: Profile): MatchResult[] {
  return sortMatches(bids.map((b) => matchBid(b, profile)));
}

/** The feed: excluded bids removed. */
export function matchAll(bids: Bid[], profile: Profile): MatchResult[] {
  return matchEvery(bids, profile).filter((m) => !m.excludedBy);
}

export const VERDICT_LABEL: { [K in Verdict]: string } = {
  go: "참여가능",
  check: "확인필요",
  no: "참여불가",
};

export const STATUS_LABEL = { pass: "충족", fail: "미충족", unknown: "확인필요" } as const;
