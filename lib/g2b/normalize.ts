// 나라장터 OpenAPI items → `bids` rows. Pure (no I/O): unit-tested with fixtures.
//
// Field names come from spec.ts only. Decisions documented here:
//
// id          bidNtceNo + "-" + bidNtceOrd (ord padded to 3 digits when numeric).
//             A 정정공고 with a new 차수 is a new row; readers show the latest
//             차수 per bid_no.
// method      "협상" in 계약체결방법명 or 낙찰방법명 → negotiation; "적격심사" → qualification;
//             anything else → other ("제안적격자" alone is not 적격심사).
// ratios      tech_ratio / price_ratio from 기술능력평가 / 입찰가격평가 배점 비율, both or
//             neither (see scoreRatios()).
// local_gov   name heuristic, see isLocalGovName().
// dates       nara timestamps are KST wall-clock ("2026-11-30 09:30:00"); stored as UTC ISO.
// changed_at  chgDt, only when the notice really changed (see changedAt()).
// urgent      "긴급" in 공고종류명 or 공고명.
// is_sw       infoBizYn = Y, swBizObjYn = Y, 업종코드 1468 in 면허제한정보, or an SW
//             keyword in the title (but "유지관리/유지보수" alone next to facility
//             words such as 시설물 · 청소 · 승강기 is not enough, and "프로그램 / 디지털"
//             count only next to 개발 · 구축 · 도입 …). Only SW rows are stored, plus
//             rows already stored (the collector keeps updating those).
// requirements from the API only: one `license` rule from 면허제한정보 and one
//             `region` rule from 참가가능지역정보, status `api_only`.

import { isBidId } from "../domain/ids";
import type { Attachment, ContractMethod, Requirement } from "../domain/types";
import { REGIONS, regionOf } from "../domain/match";
import type { BidRow, Json } from "../db/types";
import { toJson } from "../db/mappers";
import type { G2bItem } from "./envelope";
import { BID_FIELDS, LICENSE_FIELDS, REGION_FIELDS, SW_LICENSE_CODE } from "./spec";

/** Every `bids` column the collector writes (collected_at keeps its insert default). */
export type BidWrite = Omit<BidRow, "collected_at">;

// ---- field access -----------------------------------------------------------------

/** Trimmed text of a field ("" and null → undefined; numbers become strings). */
export function field(item: G2bItem, key: string): string | undefined {
  const v = item[key];
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? undefined : t;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

/** A positive amount in KRW, else null (나라장터 uses 0 / "" for "not published"). */
export function amountField(item: G2bItem, key: string): number | null {
  const t = field(item, key);
  if (!t) return null;
  const n = Number(t.replace(/[,\s원]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** A rate in percent (0 < r ≤ 100), else null. */
export function rateField(item: G2bItem, key: string): number | null {
  const t = field(item, key);
  if (!t) return null;
  const n = Number(t.replace(/[%\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
}

/**
 * A 나라장터 timestamp read as KST → UTC ISO string. Accepts
 * "2026-11-30 09:30:00", "2026-11-30 09:30", "2026/11/30 09:30",
 * "20261130093000", "202611300930" and a bare date ("2026-11-30" → 00:00 KST).
 */
export function parseKst(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  const m =
    v.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/) ??
    v.match(/^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/);
  if (!m) return null;
  const [Y, M, D, H, Mi, S] = m.slice(1, 7).map((x) => (x === undefined ? 0 : Number(x)));
  if (M < 1 || M > 12 || D < 1 || D > 31 || H > 24 || (H === 24 && (Mi > 0 || S > 0)) || Mi > 59 || S > 59) return null;
  if (new Date(Date.UTC(Y, M - 1, D)).getUTCMonth() !== M - 1) return null; // e.g. 2026-02-30
  // KST is UTC+9 all year (no daylight saving).
  return new Date(Date.UTC(Y, M - 1, D, H - 9, Mi, S)).toISOString();
}

/** Same instant (or both empty). Tolerates different ISO spellings from Postgres. */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) ? ta === tb : a === b;
}

// ---- identity ---------------------------------------------------------------------

export function normalizeOrd(ord: string | undefined): string {
  const o = (ord ?? "").trim();
  if (!o) return "000";
  return /^\d+$/.test(o) ? o.padStart(3, "0") : o;
}

/** Join key for list items and per-notice rows (면허제한, 지역, 첨부). */
export function noticeKey(item: G2bItem, noKey = "bidNtceNo", ordKey = "bidNtceOrd"): string | null {
  const no = field(item, noKey)?.replace(/\s+/g, "");
  if (!no) return null;
  return `${no}-${normalizeOrd(field(item, ordKey))}`;
}

/** Group per-notice rows (면허제한, 참가가능지역, 첨부) by notice key. */
export function groupByNotice(rows: readonly G2bItem[], noKey = "bidNtceNo", ordKey = "bidNtceOrd"): Map<string, G2bItem[]> {
  const out = new Map<string, G2bItem[]>();
  for (const r of rows) {
    const k = noticeKey(r, noKey, ordKey);
    if (!k) continue;
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

// ---- classification ---------------------------------------------------------------

export function contractMethod(contract: string | undefined, award: string | undefined): ContractMethod {
  const text = `${contract ?? ""} ${award ?? ""}`;
  if (text.includes("협상")) return "negotiation";
  // 적격심사 award texts all say so ("적격심사제-관리규정외 수기심사(총점입력)").
  // "규격가격동시입찰-제안적격자 중 예가 내 최저가 투찰자" also contains 적격 but has no
  // 낙찰하한율: the 적격심사 calculator does not model it.
  if (text.includes("적격심사")) return "qualification";
  return "other";
}

/** A whole percent 0..100 ("90", "90.0"), else null. */
function wholePercent(t: string | undefined): number | null {
  if (!t || !/^\d{1,3}(?:\.0+)?$/.test(t)) return null;
  const n = Number(t);
  return n <= 100 ? n : null;
}

/**
 * 기술·가격 배점 (techAbltEvlRt / bidPrceEvlRt) as a pair: both whole percents that
 * sum to 100, else null ("" on notices without 배점, one value missing, decimals,
 * garbage). supabase/migrations/0005_bid_ratios_and_method.sql applies the same rule.
 */
export function scoreRatios(item: G2bItem): { tech: number; price: number } | null {
  const tech = wholePercent(field(item, BID_FIELDS.techRatio));
  const price = wholePercent(field(item, BID_FIELDS.priceRatio));
  return tech !== null && price !== null && tech + price === 100 ? { tech, price } : null;
}

// 시·도 names (official and short) that open a local-government agency name.
const PROVINCE_PREFIX =
  /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청북|충청남|충북|충남|전라북|전라남|전북|전남|경상북|경상남|경북|경남|제주|전남광주)/;
const LOCAL_SUFFIX_ENTERPRISE = /(도시공사|도시개발공사|개발공사|교통공사|도시철도공사|주택도시공사|관광공사|시설공단|시설관리공단|환경공단|에너지공사|농수산식품공사|의료원)$/;
const NATIONAL_PREFIX = /^(한국|국가|국립|국민|대한|중앙|정부)/;
const MILITARY = /(육군|해군|공군|국군|해병대|군수|합동참모|국방)/;

/**
 * 지방자치단체 계약(지방계약법, 복수예비가격 ±3%) by agency name. Heuristic,
 * true when the name shows any of:
 * - 특별시 / 광역시 / 특별자치시 / 특별자치도 / 도 names (서울특별시, 경기도 수원시, 강원특별자치도)
 * - 시청 · 군청 · 구청 · 도청 · 교육청 · 교육지원청 · 의회
 * - a 시·군·구 name as its own word (수원시, 홍성군, 강남구 …), except military units (육군, 공군 …)
 * - a local public enterprise: a 시·도 prefix + 도시공사 / 교통공사 / 시설공단 / 관광공사 / 의료원 …
 *   (서울교통공사, 부산시설공단). National ones (한국·국가·국립…) are excluded.
 * National ministries, 조달청 and its 지방조달청, and 공공기관 are false. When the
 * 공고기관 is 조달청 acting for a local 수요기관, the 수요기관 name decides.
 */
export function isLocalGovName(name: string | undefined): boolean {
  if (!name) return false;
  const n = name.replace(/\s+/g, " ").trim();
  if (!n || MILITARY.test(n)) return false;
  if (/조달청/.test(n)) return false;
  if (/(특별시|광역시|특별자치시|특별자치도)/.test(n)) return true;
  if (/^(경기|강원|충청북|충청남|전라북|전라남|경상북|경상남|제주)도(\s|$|청|의회|교육)/.test(n)) return true;
  if (/(시청|군청|구청|도청|교육청|교육지원청)/.test(n)) return true;
  if (/[가-힣](시|군|구)의회/.test(n)) return true;
  if (/(^|\s)[가-힣]{1,5}(시|군|구)(\s|$)/.test(n)) return true;
  if (!NATIONAL_PREFIX.test(n) && LOCAL_SUFFIX_ENTERPRISE.test(n.split(" ")[0]) && PROVINCE_PREFIX.test(n)) return true;
  return false;
}

/**
 * SW 공고 title keywords: the task brief list, 클라우드 · 인공지능 · 정보보호 · 전자정부,
 * and (review 2026-11-30) 빅데이터 · 정보보안 · 보안관제 · 정보통신 · 전자결재 · 챗봇 ·
 * 키오스크 · 솔루션 · 메타버스 · 디지털 트윈.
 * Latin abbreviations (SW, S/W, AI, ICT, ISP, ISMP, DBMS, DB, GIS) match only as their own
 * word: not inside a longer Latin word ("AIR", "SWAT", "KDB", "GISA"), while Korean text may
 * follow directly ("AI기반", "DB구축"). DBMS is listed itself because the word rule would
 * not let "DB" match inside it. Case-sensitive: titles write these in capitals.
 */
export const SW_TITLE =
  /시스템|소프트웨어|정보화|홈페이지|누리집|플랫폼|유지관리|유지보수|빅데이터|데이터|전산|앱|웹|클라우드|인공지능|정보보호|정보보안|보안관제|정보통신|전자정부|전자결재|챗봇|키오스크|솔루션|메타버스|디지털\s*트윈|(?<![A-Za-z])(?:S\/W|SW|AI|ICT|ISP|ISMP|DBMS|DB|GIS)(?![A-Za-z])/;
const SW_TITLE_ALL = new RegExp(SW_TITLE.source, "g");

/**
 * Words that are SW only in some titles: "학사관리 프로그램 개발", "디지털 전환" are;
 * "청소년 문화 프로그램 운영", "디지털 성범죄 예방교육" are not. They count when the title
 * also names SW work (WEAK_SW_COMPANION); otherwise the notice is left to the 1468 check.
 */
const WEAK_SW_TITLE = /프로그램|디지털/g;
const WEAK_SW_COMPANION = /개발|구축|고도화|개선|도입|설치|구매|라이선스|업그레이드|전환|유지관리|유지보수/;

/** Keywords that also name building and plant maintenance. */
const GENERIC_SW_WORDS = new Set(["유지관리", "유지보수"]);
/**
 * Facility work that shares those words ("청사 시설물 유지관리"). A title whose only
 * SW keyword is generic and that names one of these is not SW unless another
 * signal (정보화사업, SW사업, 업종 1468) says so. Real SW maintenance almost
 * always restricts 업종 to 1468, so this drops noise, not notices.
 */
const FACILITY_WORK =
  /시설물|청소|미화|도로|건축물|조경|승강기|엘리베이터|냉난방|공조|소방|전기설비|가로등|보안등|하수|상수도|정수장|교량|터널|선박|차량|수목|녹지|공원|방역|경비|급식|세탁|폐기물|보일러|배관|펌프|발전기|저수지|제방|하천/;

export interface SwClass {
  isSw: boolean;
  /** Why it counts as SW (for raw / debugging). */
  reasons: string[];
  /**
   * Not SW by what is known, but the title does not rule it out (no SW word but no
   * facility word either, a weak word alone, or a generic word next to facility work):
   * a 1468 row in 면허제한정보 would make it SW, so it is worth a per-notice lookup.
   */
  ambiguous: boolean;
}

/** 공공조달분류 대분류 of IT work. Every notice in it is SW work for this product. */
export const ICT_CATEGORY = "ICT 서비스";

/**
 * Title words that mean IT work even when the notice is filed under another 대분류
 * (an agency may file "홈페이지 유지관리" under 매체제작). Generic words such as 시스템,
 * 유지보수, AI, 플랫폼 or 프로그램 are not enough there: in the first live run they let
 * through 시설물 maintenance, 여행 programmes, 건축 설계 and 홍보 work.
 */
const IT_WORK_OUTSIDE_ICT = /소프트웨어|홈페이지|누리집|정보시스템|전산시스템|전자정부/g;
/**
 * Outside ICT, building or improving software also counts: a system, platform, app or DB
 * word followed closely by 개발 / 고도화 / 구축 ("통합학습지원시스템 고도화 개발"), or a
 * platform, app or software word followed by 유지보수 / 유지관리 ("참여플랫폼 시스템
 * 유지보수"). "시스템 … 유지보수" alone is left out: outside ICT it is mostly equipment.
 * NOT_SW_CONTEXT drops courses, events, construction, design and 감리 that use the same words.
 */
const IT_BUILD_OUTSIDE_ICT =
  /(?:시스템|플랫폼|소프트웨어|프로그램|어플리케이션|애플리케이션|웹사이트|데이터베이스|앱|(?<![A-Za-z])(?:S\/W|SW|DB|GIS)(?![A-Za-z]))[^,()[\]]{0,8}?(?:고도화|개발|구축)/;
const IT_UPKEEP_OUTSIDE_ICT =
  /(?:플랫폼|소프트웨어|어플리케이션|애플리케이션|웹사이트|앱|(?<![A-Za-z])(?:S\/W|SW)(?![A-Za-z]))[^,()[\]]{0,10}?(?:유지보수|유지관리)/;
const NOT_SW_CONTEXT = /과정|교육|연수|체험|탐방|대회|캠프|공모|설계|감리|건립|공사|조성|시뮬레이터/;

export function classifySw(item: G2bItem, licenseCodes: readonly string[]): SwClass {
  const reasons: string[] = [];
  if (field(item, BID_FIELDS.infoBiz)?.toUpperCase() === "Y") reasons.push("정보화사업");
  if (field(item, BID_FIELDS.swBiz)?.toUpperCase() === "Y") reasons.push("SW사업");
  if (licenseCodes.includes(SW_LICENSE_CODE)) reasons.push(`업종 ${SW_LICENSE_CODE}`);
  const category = field(item, BID_FIELDS.categoryLarge)?.trim();
  if (category === ICT_CATEGORY) {
    const mid = field(item, BID_FIELDS.categoryMid)?.trim();
    reasons.push(`분류 '${mid ? `${category} > ${mid}` : category}'`);
  }
  const title = field(item, BID_FIELDS.title) ?? "";
  const strong = title.match(SW_TITLE_ALL) ?? [];
  const weak = title.match(WEAK_SW_TITLE) ?? [];
  const words = [...new Set([...strong, ...(weak.length > 0 && WEAK_SW_COMPANION.test(title) ? weak : [])])];

  if (category && category !== ICT_CATEGORY) {
    // Filed outside ICT: only an explicit signal or an unmistakable IT word counts. Title
    // words still make it worth a per-notice 면허 lookup (a 1468 row would make it SW).
    const itWords = [...new Set(title.match(IT_WORK_OUTSIDE_ICT) ?? [])];
    if (itWords.length > 0) reasons.push(`공고명 '${itWords.join("', '")}'`);
    else if (!NOT_SW_CONTEXT.test(title)) {
      const work = title.match(IT_BUILD_OUTSIDE_ICT) ?? title.match(IT_UPKEEP_OUTSIDE_ICT);
      if (work) reasons.push(`공고명 '${work[0].trim()}'`);
    }
    const isSw = reasons.length > 0;
    return { isSw, reasons, ambiguous: !isSw && (words.length > 0 || weak.length > 0) };
  }

  // ICT 서비스, or no category on the item: the title rules as before.
  const genericOnly = words.length > 0 && words.every((w) => GENERIC_SW_WORDS.has(w));
  const facility = FACILITY_WORK.test(title);
  if (words.length > 0 && !(genericOnly && reasons.length === 0 && facility)) {
    reasons.push(`공고명 '${words.join("', '")}'`);
  }
  const isSw = reasons.length > 0;
  return { isSw, reasons, ambiguous: !isSw && (words.length > 0 || weak.length > 0 || !facility) };
}

/** True when a title alone marks an SW notice (used for 사전규격, which has no 업종 data). */
export function isSwTitle(title: string): boolean {
  return classifySw({ [BID_FIELDS.title]: title }, []).isSw;
}

// Title → keywords. Canonical names match the profile's 관심 키워드 vocabulary.
const KEYWORDS: readonly [string, RegExp][] = [
  ["유지관리", /유지관리/],
  ["유지보수", /유지보수/],
  ["홈페이지", /홈페이지|누리집|웹사이트/],
  ["웹", /웹|web/i],
  ["웹접근성", /웹\s*접근성/],
  ["민원", /민원/],
  ["포털", /포털/],
  ["플랫폼", /플랫폼/],
  ["데이터", /데이터|DB구축/],
  ["구축", /구축/],
  ["고도화", /고도화/],
  ["기능개선", /기능\s*개선/],
  ["운영", /운영/],
  ["개발", /개발/],
  ["교육", /교육|학사|이러닝|e-?러닝/],
  ["연구", /연구/],
  ["보안", /보안|정보보호/],
  ["클라우드", /클라우드/],
  ["인공지능", /인공지능|(^|[^A-Za-z])AI([^A-Za-z]|$)/],
  ["앱", /앱|애플리케이션|어플리케이션|모바일/],
  ["전산", /전산/],
  ["정보화", /정보화|ISP|ISMP/],
  ["통신망", /통신망|네트워크/],
  ["서버", /서버/],
  ["하드웨어", /하드웨어|H\/W/],
  ["콘텐츠", /콘텐츠|컨텐츠/],
  ["GIS", /GIS|공간정보/],
  ["키오스크", /키오스크/],
  ["콜센터", /콜센터|상담센터/],
  ["그룹웨어", /그룹웨어|전자결재/],
];

export function deriveKeywords(title: string): string[] {
  const out: string[] = [];
  for (const [kw, re] of KEYWORDS) if (re.test(title) && !out.includes(kw)) out.push(kw);
  return out;
}

// ---- attachments ------------------------------------------------------------------

const isHttp = (u: string) => /^https?:\/\//i.test(u);

/** ntceSpecDocUrl1..10 paired with ntceSpecFileNm1..10, http(s) only, de-duplicated. */
export function attachmentsFromItem(item: G2bItem): Attachment[] {
  const out: Attachment[] = [];
  for (let i = 1; i <= BID_FIELDS.specDocCount; i++) {
    const url = field(item, `${BID_FIELDS.specDocUrlPrefix}${i}`);
    if (!url || !isHttp(url) || out.some((a) => a.url === url)) continue;
    out.push({ name: field(item, `${BID_FIELDS.specFileNamePrefix}${i}`) ?? `첨부 파일 ${i}`, url });
  }
  return out;
}

/** Attachment rows from the separate 첨부파일 operation (v1.3), candidate field names in spec.ts. */
export function attachmentsFromRows(rows: readonly G2bItem[], nameKeys: readonly string[], urlKeys: readonly string[]): Attachment[] {
  const out: Attachment[] = [];
  for (const r of rows) {
    const url = urlKeys.map((k) => field(r, k)).find((u) => u && isHttp(u));
    if (!url || out.some((a) => a.url === url)) continue;
    const name = nameKeys.map((k) => field(r, k)).find(Boolean);
    out.push({ name: name ?? `첨부 파일 ${out.length + 1}`, url });
  }
  return out;
}

// ---- requirements from the API ---------------------------------------------------------

/** 4-digit 업종코드 in a 면허제한 text ("소프트웨어사업자(컴퓨터관련서비스사업)/1468", "[1468] …"). */
export function licenseCodes(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/(?<!\d)(\d{4})(?!\d)/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

export interface LicenseInfo {
  /** Every code in 면허제한명 and 허용업종목록. */
  codes: string[];
  requirements: Requirement[];
}

/**
 * 면허제한정보 rows of one notice → requirements.
 * - One restricted 업종 (plus its 허용업종): one `license` rule, anyOf all codes.
 * - Several restricted 업종: we cannot tell from the rows whether all or any are
 *   needed (제한그룹 semantics UNVERIFIED, spec.ts), so the `license` rule lists
 *   them all and a `licenseCheck` item over the restricted codes passes only
 *   when the company holds every one of them; otherwise it stays 확인필요.
 * - Rows without a readable code: a `manual` item quoting them.
 * No rows: no license restriction, no requirement.
 */
export function licenseRequirements(rows: readonly G2bItem[] | undefined): LicenseInfo {
  if (!rows || rows.length === 0) return { codes: [], requirements: [] };
  const primary: string[] = [];
  const permitted: string[] = [];
  const quotes: string[] = [];
  const allowedText: string[] = [];
  for (const r of rows) {
    const name = field(r, LICENSE_FIELDS.name);
    const allowed = field(r, LICENSE_FIELDS.permitted);
    if (name && !quotes.includes(name)) quotes.push(name);
    if (allowed && !allowedText.includes(allowed)) allowedText.push(allowed);
    for (const c of licenseCodes(name)) if (!primary.includes(c)) primary.push(c);
    for (const c of licenseCodes(allowed)) if (!permitted.includes(c)) permitted.push(c);
  }
  const codes = [...primary, ...permitted.filter((c) => !primary.includes(c))];
  const quote = [quotes.join(" / "), allowedText.length ? `허용업종: ${allowedText.join(" / ")}` : ""].filter(Boolean).join(" · ");
  const source = { kind: "api" as const, label: "면허제한정보", quote: quote || "면허제한 항목" };
  if (codes.length === 0) {
    return {
      codes,
      requirements: [
        {
          id: "license",
          title: "업종(면허) 제한",
          rule: { type: "manual", reason: "업종코드를 읽지 못한 면허 제한. 공고문에서 업종 확인" },
          source,
        },
      ],
    };
  }
  const requirements: Requirement[] = [{ id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: codes }, source }];
  if (primary.length > 1) {
    requirements.push({
      id: "license-combo",
      title: "복수 업종 제한",
      // Unclear whether all or one is needed; the engine settles it when the company holds all.
      rule: {
        type: "licenseCheck",
        codes: primary,
        reason: `업종 제한이 여러 개(${primary.join(", ")}). 모두 필요한지 하나만 필요한지 공고문에서 확인`,
      },
      source,
    });
  }
  return { codes, requirements };
}

/**
 * 시·도 names → REGIONS short names; anything finer (경기도 수원시) stays as
 * written, and the engine judges it by the 시·도 it starts with (확인필요
 * for a company in that 시·도, 참여불가 elsewhere). 광주광역시 and 전라남도
 * are the two halves of 전남광주통합특별시 (2026-07-01): both together become
 * "전남광주"; one alone stays as written (narrower than 전남광주, so
 * 확인필요 for a 전남광주 company).
 */
export function mapRegionNames(names: readonly string[]): string[] | "nationwide" {
  const cleaned = names.map((n) => n.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (cleaned.length === 0 || cleaned.some((n) => n === "전국" || n === "전국(제한없음)")) return "nationwide";
  const out: string[] = [];
  const push = (v: string) => {
    if (!out.includes(v)) out.push(v);
  };
  const halves = new Set(["광주광역시", "광주", "전라남도", "전남"]);
  const hasGwangju = cleaned.some((n) => n === "광주광역시" || n === "광주");
  const hasJeonnam = cleaned.some((n) => n === "전라남도" || n === "전남");
  for (const n of cleaned) {
    if (halves.has(n)) {
      if (hasGwangju && hasJeonnam) push("전남광주");
      else push(n === "광주" ? "광주광역시" : n === "전남" ? "전라남도" : n);
      continue;
    }
    const short = regionOf(n);
    push(short && REGIONS.includes(short) ? short : n);
  }
  return out;
}

/** Source label of a region item read from 참가가능지역정보 (a lookup the collector made). */
export const REGION_LOOKUP_LABEL = "참가가능지역정보";
/** Source label of a region item taken from the list field 참가제한지역명 (fallback only). */
export const REGION_LIST_LABEL = "입찰공고 참가제한지역";

export function regionRequirement(names: readonly string[], label: string): Requirement {
  const allowed = mapRegionNames(names);
  const raw = names.map((n) => n.trim()).filter(Boolean);
  return {
    id: "region",
    title: "참가 가능 지역",
    rule: { type: "region", allowed },
    source: {
      kind: "api",
      label,
      quote: allowed === "nationwide" ? (raw.length ? `${raw.join(", ")}(제한 없음)` : "참가가능지역 지정 없음(전국)") : `${raw.join(", ")} 소재 업체`,
    },
  };
}

/** Split a list field such as 참가제한지역명 ("서울특별시, 경기도"). */
export function splitList(text: string | undefined): string[] {
  if (!text) return [];
  return text
    .split(/[,，、|^\n;/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---- notice → row -----------------------------------------------------------------------

/** What the collector looked up for one notice besides the list item. */
export interface NoticeFacts {
  /** 면허제한정보 rows; meaningful only when `licenseCovered`. */
  licenseRows?: readonly G2bItem[];
  /** True when the 면허제한 lookup covered this notice, so "no rows" means "no restriction". */
  licenseCovered: boolean;
  /** 참가가능지역정보 rows; meaningful only when `regionCovered`. */
  regionRows?: readonly G2bItem[];
  regionCovered: boolean;
  /** Attachments from the separate 첨부파일 operation, if it was called. */
  extraAttachments?: readonly Attachment[];
}

export interface NormalizedBid {
  row: BidWrite;
  /** The same requirements as row.requirements, as domain objects. */
  requirements: Requirement[];
  sw: SwClass;
  /**
   * Requirement types this run looked up for this notice (면허제한정보, 참가가능지역정보);
   * stored items of the others are carried over on merge. A region item taken from the
   * list's 참가제한지역명 does not count: it is only a fallback for a notice never looked up.
   */
  covered: { license: boolean; region: boolean };
  /** 사전규격등록번호 this notice grew out of. */
  prespecNo: string | null;
}

/** When chgDt marks a real change: a 변경/정정/취소 kind, a later 차수, a reason, or a time after posting. */
function changedAt(item: G2bItem, ord: string, postedAt: string | null): string | null {
  const chg = parseKst(field(item, BID_FIELDS.changedAt));
  if (!chg) return null;
  const kind = field(item, BID_FIELDS.noticeKind) ?? "";
  if (/변경|정정|취소/.test(kind) || ord !== "000" || field(item, BID_FIELDS.changeReason)) return chg;
  if (!postedAt) return chg;
  return Math.abs(Date.parse(chg) - Date.parse(postedAt)) > 60_000 ? chg : null;
}

/**
 * One 용역 list item → a `bids` row (requirements from the API, status
 * api_only). Returns null when the item has no 공고번호 or 공고명, or when
 * 공고번호-차수 is not a valid notice id (lib/domain/ids.ts).
 * The caller drops rows with `sw.isSw === false`.
 */
export function normalizeBid(item: G2bItem, facts: NoticeFacts, now: Date): NormalizedBid | null {
  const no = field(item, BID_FIELDS.no)?.replace(/\s+/g, "");
  const title = field(item, BID_FIELDS.title);
  if (!no || !title) return null;
  const ord = normalizeOrd(field(item, BID_FIELDS.ord));
  if (!isBidId(`${no}-${ord}`)) return null;
  const agency = field(item, BID_FIELDS.agency) ?? field(item, BID_FIELDS.demandAgency) ?? "";
  const demand = field(item, BID_FIELDS.demandAgency) ?? null;
  const contract = field(item, BID_FIELDS.contractMethod);
  const award = field(item, BID_FIELDS.awardMethod);
  const kind = field(item, BID_FIELDS.noticeKind) ?? null;
  const postedAt = parseKst(field(item, BID_FIELDS.postedAt));

  const license = facts.licenseCovered ? licenseRequirements(facts.licenseRows) : { codes: [], requirements: [] };
  const sw = classifySw(item, license.codes);

  const requirements: Requirement[] = [...license.requirements];
  const regionNames = (facts.regionRows ?? []).map((r) => field(r, REGION_FIELDS.name)).filter((n): n is string => Boolean(n));
  if (facts.regionCovered && regionNames.length > 0) {
    requirements.push(regionRequirement(regionNames, REGION_LOOKUP_LABEL));
  } else {
    // Fallback: the list's 참가제한지역명. merge.ts prefers a stored 참가가능지역정보 item
    // over it while this run did not look the notice up (covered.region false).
    const listed = splitList(field(item, BID_FIELDS.regionLimitName));
    if (listed.length > 0) {
      requirements.push(regionRequirement(listed, REGION_LIST_LABEL));
    } else if (facts.regionCovered) {
      requirements.push(regionRequirement([], REGION_LOOKUP_LABEL));
    }
  }

  const attachments = attachmentsFromItem(item);
  for (const a of facts.extraAttachments ?? []) if (!attachments.some((x) => x.url === a.url)) attachments.push(a);
  const ratios = scoreRatios(item);

  const row: BidWrite = {
    id: `${no}-${ord}`,
    bid_no: no,
    bid_ord: ord,
    title,
    agency,
    demand_agency: demand,
    work_type: field(item, BID_FIELDS.workType) ?? null,
    is_sw: sw.isSw,
    contract_method: contract ?? null,
    award_method: award ?? null,
    method: contractMethod(contract, award),
    est_price: amountField(item, BID_FIELDS.estPrice),
    budget: amountField(item, BID_FIELDS.budget),
    base_price: null,
    lower_rate: rateField(item, BID_FIELDS.lowerRate),
    tech_ratio: ratios?.tech ?? null,
    price_ratio: ratios?.price ?? null,
    local_gov: isLocalGovName(demand ?? undefined) || isLocalGovName(agency),
    posted_at: postedAt,
    question_at: null,
    // 직찰 notices (bids handed in at the opening) have no 입찰마감일시; the opening is
    // then the last moment to bid. 36 of 314 notices in the first live run.
    close_at: parseKst(field(item, BID_FIELDS.closeAt)) ?? parseKst(field(item, BID_FIELDS.openAt)),
    open_at: parseKst(field(item, BID_FIELDS.openAt)),
    notice_kind: kind,
    changed_at: changedAt(item, ord, postedAt),
    change_reason: field(item, BID_FIELDS.changeReason) ?? null,
    urgent: /긴급/.test(kind ?? "") || /긴급/.test(title),
    notice_url: field(item, BID_FIELDS.detailUrl) ?? field(item, BID_FIELDS.noticeUrl) ?? null,
    attachments: toJson(attachments),
    keywords: deriveKeywords(title),
    summary: null,
    scope: [],
    requirements: toJson(requirements),
    requirements_status: "api_only",
    extraction_meta: null,
    competition: null,
    raw: rawJson(item, facts, sw),
    updated_at: now.toISOString(),
  };
  return {
    row,
    requirements,
    sw,
    covered: { license: facts.licenseCovered, region: facts.regionCovered },
    prespecNo: field(item, BID_FIELDS.prespecNo) ?? null,
  };
}

function rawJson(item: G2bItem, facts: NoticeFacts, sw: SwClass): Json {
  return toJson({
    item,
    licenseLimit: facts.licenseCovered ? (facts.licenseRows ?? []) : null,
    region: facts.regionCovered ? (facts.regionRows ?? []) : null,
    swReasons: sw.reasons,
  });
}
