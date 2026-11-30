import type {
  Bid,
  CheckResult,
  CompanySize,
  MatchResult,
  Profile,
  Requirement,
  Verdict,
} from "./types";
import { formatWon } from "./format";

// Deterministic eligibility engine.
// Every requirement resolves to pass / fail / unknown with a one-line reason.
// Any fail → 참여불가, any unknown → 확인필요, otherwise 참여가능.
// Nothing here guesses: when the profile lacks the fact, the answer is unknown.

const CREDIT_ORDER = [
  "AAA", "AA+", "AA0", "AA-", "A+", "A0", "A-",
  "BBB+", "BBB0", "BBB-", "BB+", "BB0", "BB-",
  "B+", "B0", "B-", "CCC+", "CCC0", "CCC-", "CC", "C", "D",
];

export const CREDIT_GRADES = CREDIT_ORDER;

export const SIZE_LABEL: { [K in CompanySize]: string } = {
  micro: "소상공인",
  small: "소기업",
  medium: "중기업",
  large: "중견·대기업",
};

/** Reference date for validity checks: the viewer's today. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function checkRequirement(req: Requirement, profile: Profile, now: number): CheckResult {
  const rule = req.rule;
  switch (rule.type) {
    case "license": {
      const held = profile.licenses.find((l) => rule.anyOf.includes(l.code));
      return held
        ? { requirement: req, status: "pass", note: `${held.name}(${held.code}) 등록 업종으로 충족` }
        : { requirement: req, status: "fail", note: `요구 업종 ${rule.anyOf.join(", ")} 중 등록된 업종이 없음` };
    }
    case "region": {
      if (rule.allowed === "nationwide") {
        return { requirement: req, status: "pass", note: "지역 제한 없음(전국)" };
      }
      return rule.allowed.includes(profile.region)
        ? { requirement: req, status: "pass", note: `본사 소재지 ${profile.region}가 참가 가능 지역에 포함` }
        : { requirement: req, status: "fail", note: `참가 가능 지역(${rule.allowed.join(", ")})에 ${profile.region} 미포함` };
    }
    case "companySize": {
      const ok = rule.allowed.includes(profile.size);
      const allowed = rule.allowed.map((s) => SIZE_LABEL[s]).join("·");
      return ok
        ? { requirement: req, status: "pass", note: `${SIZE_LABEL[profile.size]}로 ${allowed} 제한 충족` }
        : { requirement: req, status: "fail", note: `${allowed}만 참가 가능, 현재 ${SIZE_LABEL[profile.size]}` };
    }
    case "directProduction": {
      const cert = profile.directProduction.find((d) => d.product === rule.product);
      if (!cert) {
        return { requirement: req, status: "fail", note: `'${rule.product}' 직접생산확인 증명서 없음` };
      }
      const valid = new Date(cert.validUntil).getTime() >= now;
      return valid
        ? { requirement: req, status: "pass", note: `직접생산확인 유효(~${cert.validUntil.replaceAll("-", ".")})` }
        : { requirement: req, status: "fail", note: `직접생산확인 유효기간 만료(${cert.validUntil.replaceAll("-", ".")})` };
    }
    case "record": {
      const year = new Date(now).getFullYear();
      const matching = profile.records.filter(
        (r) =>
          year - r.year < rule.withinYears &&
          r.keywords.some((k) => rule.keywords.includes(k)),
      );
      if (profile.records.length === 0) {
        return { requirement: req, status: "unknown", note: "프로필에 수행 실적이 없어 판단할 수 없음" };
      }
      const top = matching.reduce<(typeof matching)[number] | undefined>(
        (m, r) => (!m || r.amount > m.amount ? r : m),
        undefined,
      );
      const best = top?.amount ?? 0;
      if (top && best >= rule.minAmount) {
        return {
          requirement: req,
          status: "pass",
          note: `'${top.title}'(${formatWon(top.amount)}) 실적이 기준 ${formatWon(rule.minAmount)} 이상`,
        };
      }
      return matching.length > 0
        ? {
            requirement: req,
            status: "unknown",
            note: `유사 실적은 있으나 단일 건 최대 ${formatWon(best)}로 기준 ${formatWon(rule.minAmount)} 미달. 합산 인정 여부를 공고문에서 확인`,
          }
        : { requirement: req, status: "unknown", note: `최근 ${rule.withinYears}년 유사 실적을 찾지 못함. 실적 인정 범위를 공고문에서 확인` };
    }
    case "credit": {
      const have = CREDIT_ORDER.indexOf(profile.creditGrade);
      const need = CREDIT_ORDER.indexOf(rule.minGrade);
      if (have < 0) {
        return { requirement: req, status: "unknown", note: "프로필에 신용평가등급이 없음" };
      }
      return have <= need
        ? { requirement: req, status: "pass", note: `신용평가 ${profile.creditGrade}로 기준 ${rule.minGrade} 이상` }
        : { requirement: req, status: "fail", note: `신용평가 ${profile.creditGrade}로 기준 ${rule.minGrade} 미달` };
    }
    case "manual":
      return { requirement: req, status: "unknown", note: rule.reason };
  }
}

function overall(checks: CheckResult[]): Verdict {
  if (checks.some((c) => c.status === "fail")) return "no";
  if (checks.some((c) => c.status === "unknown")) return "check";
  return "go";
}

function fitScore(bid: Bid, profile: Profile): { fit: number; reasons: string[] } {
  const reasons: string[] = [];
  const interests = profile.interests.map((s) => s.toLowerCase());
  const hits = bid.keywords.filter((k) => interests.includes(k.toLowerCase()));
  let fit = 30 + Math.min(hits.length, 4) * 12;
  if (hits.length) reasons.push(`관심 키워드 ${hits.slice(0, 3).join(", ")}`);

  if (bid.estPrice >= profile.amountMin && bid.estPrice <= profile.amountMax) {
    fit += 12;
    reasons.push("희망 금액대");
  } else {
    fit -= 10;
  }

  const sameAgency = profile.records.some((r) => r.agency === bid.agency);
  if (sameAgency) {
    fit += 10;
    reasons.push("같은 기관 수행 이력");
  }
  return { fit: Math.max(5, Math.min(99, fit)), reasons };
}

export function matchBid(bid: Bid, profile: Profile, now = new Date(todayIso()).getTime()): MatchResult {
  const excluded = profile.excludes.find((x) => x && bid.title.includes(x));
  const checks = bid.requirements.map((r) => checkRequirement(r, profile, now));
  const { fit, reasons } = fitScore(bid, profile);
  return {
    bid,
    verdict: overall(checks),
    checks,
    fit,
    fitReasons: reasons,
    excludedBy: excluded,
  };
}

const VERDICT_ORDER: { [K in Verdict]: number } = { go: 0, check: 1, no: 2 };

export function matchAll(bids: Bid[], profile: Profile): MatchResult[] {
  return bids
    .map((b) => matchBid(b, profile))
    .filter((m) => !m.excludedBy)
    .sort(
      (a, b) =>
        VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] ||
        a.bid.closeOffset - b.bid.closeOffset ||
        b.fit - a.fit,
    );
}

export const VERDICT_LABEL: { [K in Verdict]: string } = {
  go: "참여가능",
  check: "확인필요",
  no: "참여불가",
};

export const STATUS_LABEL = { pass: "충족", fail: "미충족", unknown: "확인필요" } as const;
