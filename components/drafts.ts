// Deterministic first drafts. They work with no AI at all; Claude, when it is
// available, rewrites them on the server from the same facts
// (POST /api/ai/draft, /api/ai/memo). Pure: safe on server and client.
//
// Live notices may lack 추정가격, 기초금액, 과업 범위 or competition data, so
// every line here has a fallback instead of printing NaN or "undefined".

import type { MatchResult, Profile } from "@/lib/domain/types";
import { SIZE_LABEL, STATUS_LABEL, VERDICT_LABEL, regionLabel } from "@/lib/domain/match";
import type { Bid } from "@/lib/domain/types";
import {
  KR_WEEKDAY_HOLIDAYS,
  businessDayNumber,
  formatWon,
  formatWonExact,
  fullDate,
  fullDateTime,
  kstDayStart,
  kstParts,
  median,
} from "@/lib/domain/format";
import {
  DEFAULT_LOWER_RATE,
  DEFAULT_OUR_RATE,
  assumedBasePrice,
  qualificationBand,
  qualificationValidity,
  suggestedQualificationAmount,
} from "@/lib/domain/pricing";
import { methodLabel, titleStem } from "./labels";

const TODO = "[확인 필요]";

/** True when the last syllable has a final consonant (받침), for 은/는, 이/가. */
function hasBatchim(word: string): boolean {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0;
}

function relevantRecords(m: MatchResult, profile: Profile) {
  const kw = new Set(m.bid.keywords.map((k) => k.toLowerCase()));
  return profile.records
    .filter((r) => r.keywords.some((k) => kw.has(k.toLowerCase())))
    .sort((a, b) => b.year - a.year || b.amount - a.amount)
    .slice(0, 3);
}

const isIncumbentOf = (m: MatchResult, profile: Profile) =>
  Boolean(m.bid.competition.incumbent && m.bid.competition.incumbent.name === profile.companyName);

export function templateDraft(m: MatchResult, profile: Profile): string {
  const { bid } = m;
  const recs = relevantRecords(m, profile);
  const recLines = recs.length
    ? recs.map((r) => `  - ${r.title} (${r.agency}, ${r.year}년, ${formatWon(r.amount)})`).join("\n")
    : `  - ${TODO} 공고와 관련된 실적(회사 프로필의 수행 실적에서 찾지 못함)`;
  const company = `${profile.companyName || TODO}, ${SIZE_LABEL[profile.size]}, ${profile.region ? `${regionLabel(profile.region)}${profile.district ? ` ${profile.district}` : ""} 소재` : `소재지 ${TODO}`}`;

  if (bid.method === "negotiation") {
    const scope = bid.scope.length
      ? bid.scope.map((s) => `- ${s} 수행 방안`)
      : [`- ${TODO} 과업 범위(제안요청서의 과업 내용 확인)`];
    return [
      `## 기술제안서 목차 초안`,
      `${bid.title} · ${bid.agency}`,
      ``,
      `### Ⅰ. 제안 개요`,
      `- 사업 이해: ${bid.summary || `${TODO} 사업 목적과 범위(제안요청서 확인)`}`,
      `- 제안의 특장점${isIncumbentOf(m, profile) ? ": 현재 수행 중인 사업의 운영 이력과 장애 이력 데이터를 바탕으로 한 개선안" : `: ${TODO} 차별화 포인트 3가지`}`,
      ``,
      `### Ⅱ. 제안사 일반`,
      `- 회사 개요: ${company}`,
      `- 유사 수행 실적`,
      recLines,
      ``,
      `### Ⅲ. 사업 수행 부문`,
      ...scope,
      `- 장애 대응 체계와 서비스 수준(SLA) 관리`,
      `- 보안 및 개인정보 보호 대책`,
      ``,
      `### Ⅳ. 사업 관리 부문`,
      `- 수행 조직과 투입 인력: ${TODO} 인력 명단과 자격`,
      `- 품질 보증과 보고 체계`,
      ``,
      `### Ⅴ. 사업 지원 부문`,
      `- 교육과 기술 이전`,
      `- 하자보수와 인수인계`,
    ].join("\n");
  }

  const dp = bid.requirements.find((r) => r.rule.type === "directProduction");
  const dpLine =
    dp && dp.rule.type === "directProduction"
      ? `- 직접생산확인 증명서(${dp.rule.product}) 유효기간`
      : `- 공고문의 참가자격 요건`;
  const schedule = `- 입찰 마감 ${fullDateTime(bid.closeAt)}, 개찰 ${fullDateTime(bid.openAt)}`;

  if (bid.method === "qualification") {
    const base = assumedBasePrice(bid);
    const rate = bid.lowerRate ?? DEFAULT_LOWER_RATE;
    const band = base ? qualificationBand(base.value, rate, bid.localGov) : null;
    const smallOnly = bid.requirements.some((r) => r.rule.type === "companySize" && !r.rule.allowed.includes("medium"));
    return [
      `## 적격심사 준비 목록`,
      `${bid.title} · ${bid.agency}`,
      ``,
      `### 제출 서류(공고문 적격심사 기준과 제출 기한을 최종 확인)`,
      `- 적격심사 자료 제출서`,
      `- 이행실적 증명서`,
      recLines,
      `- 경영상태: 신용평가등급 확인서(현재 ${profile.creditGrade || TODO})`,
      smallOnly
        ? `- 중소기업·소상공인 확인서(소기업·소상공인 확인, 중소기업현황정보시스템 발급)`
        : `- 중소기업 확인서(중소기업현황정보시스템 발급)`,
      `- 신인도 가·감점 증빙(해당 시)`,
      ``,
      `### 참가자격 확인`,
      dpLine,
      ``,
      `### 투찰 메모`,
      base
        ? `- 기초금액 ${formatWon(base.value)}${base.assumed ? `(미확인, 추정가격 × 1.1로 가정)` : ""}, 낙찰하한율 ${rate.toFixed(3)}%${bid.lowerRate === undefined ? "(공고에 없어 가정)" : ""}`
        : `- 기초금액 ${TODO}: 공고 후 나라장터에서 공개 여부 확인`,
      band ? `- 낙찰하한가 범위 ${formatWon(band.floorMin)} ~ ${formatWon(band.floorMax)}` : `- 낙찰하한가 범위: 기초금액 공개 후 계산`,
      schedule,
    ].join("\n");
  }

  return [
    `## 입찰 준비 목록`,
    `${bid.title} · ${bid.agency}`,
    ``,
    `### 계약방법 확인`,
    `- ${methodLabel(bid)}: 공고문의 낙찰자 결정 방법과 제출 서류를 확인`,
    ``,
    `### 참가자격 확인`,
    dpLine,
    `- 유사 수행 실적`,
    recLines,
    `- 경영상태: 신용평가등급 확인서(현재 ${profile.creditGrade || TODO})`,
    ``,
    `### 일정`,
    schedule,
  ].join("\n");
}

export function memoOpinion(m: MatchResult, profile: Profile): string {
  const { bid, verdict, checks } = m;
  const pass = checks.filter((c) => c.status === "pass").length;
  const unknown = checks.filter((c) => c.status === "unknown");
  const fail = checks.filter((c) => c.status === "fail");
  const inc = bid.competition.incumbent;
  const bidders = bid.competition.pastBidders ?? [];
  const avg = bidders.length ? bidders.reduce((a, b) => a + b, 0) / bidders.length : null;
  const parts: string[] = [];
  parts.push(`참가자격 ${checks.length}개 항목 중 ${pass}개를 충족합니다.`);
  if (fail.length) {
    parts.push(`등록된 프로필 기준으로 ${fail.map((f) => f.requirement.title).join(", ")} 요건을 충족하지 못해 참가자격이 없습니다.`);
  }
  if (unknown.length) {
    const titles = [...new Set(unknown.map((u) => titleStem(u.requirement.title)))].join(", ");
    parts.push(`${titles}${hasBatchim(titles) ? "은" : "는"} 공고 원문 확인이 필요합니다.`);
  }
  if (inc) {
    parts.push(
      inc.name === profile.companyName
        ? `당사가 현재 수행 중인 사업(${inc.period})의 후속 공고입니다.`
        : `현 수행사는 ${inc.name}(${inc.years}년 연속)입니다.`,
    );
  }
  if (avg !== null) parts.push(`유사 공고 평균 참가업체는 ${avg.toFixed(1)}개사입니다.`);
  if (bid.method === "negotiation" && bid.competition.techScores?.length) {
    const g = median(bid.competition.techScores.map((s) => s.winner - s.runnerUp));
    parts.push(`과거 1·2위 기술점수 차이 중앙값이 ${g.toFixed(2)}점이라 가격점수(${bid.ratio ? `배점 ${bid.ratio.price}점` : "배점 10점 가정"})도 당락에 영향을 줄 수 있습니다.`);
  }
  parts.push(
    verdict === "go"
      ? "참여를 권고하며, 투찰률은 결재 시 확정합니다."
      : verdict === "check"
        ? "확인 항목이 해소되면 참여를 권고합니다."
        : "이번 공고에는 참여하지 않기를 권고합니다.",
  );
  return parts.join(" ");
}

// ---- 품의서: 투찰 기준과 준비 일정 -----------------------------------------------------

/**
 * What the price tool on the notice page is set to: the 적격심사 투찰금액 (원) or the
 * 협상 우리 투찰률 (% of 추정가격). Absent fields fall back to the tools' starting values.
 */
export interface BidPlan {
  amount?: number;
  rate?: number;
}

/**
 * The 품의서's 투찰 기준(안) line, computed from the notice and the price tool, or
 * null when the notice has no price to propose (기초금액·추정가격 unknown, other methods).
 */
export function memoBidLine(bid: Bid, plan: BidPlan = {}): string | null {
  if (bid.method === "qualification") {
    const base = assumedBasePrice(bid);
    if (!base) return null;
    const rate = bid.lowerRate ?? DEFAULT_LOWER_RATE;
    const history = bid.competition.assessRates ?? [];
    const amount = plan.amount ?? suggestedQualificationAmount(base.value, rate, history);
    const band = qualificationBand(base.value, rate, bid.localGov);
    const p = qualificationValidity(amount, base.value, rate, bid.localGov, history).model;
    const notes = [base.assumed ? "기초금액 미확인, 추정가격 × 1.1로 가정" : null, bid.lowerRate === undefined ? `낙찰하한율 ${rate.toFixed(3)}% 가정` : null].filter(Boolean);
    return (
      `투찰금액 ${formatWonExact(amount)} (기초금액 대비 ${((amount / base.value) * 100).toFixed(3)}%, 하한가 이상일 확률 ${(p * 100).toFixed(1)}%)` +
      ` · 낙찰하한가 범위 ${formatWon(band.floorMin)} ~ ${formatWon(band.floorMax)}` +
      (notes.length ? ` · ${notes.join(", ")}` : "")
    );
  }
  if (bid.method === "negotiation") {
    const rate = plan.rate ?? DEFAULT_OUR_RATE;
    return bid.estPrice === null
      ? `투찰률 ${rate.toFixed(1)}% (추정가격 미공개라 금액은 계산하지 않음)`
      : `투찰률 ${rate.toFixed(1)}% · 투찰금액 약 ${formatWon((bid.estPrice * rate) / 100)} (추정가격 기준, 부가세 제외)`;
  }
  return null;
}

export interface ScheduleItem {
  label: string;
  /** ISO. */
  at: string;
  /** "공고" for dates the notice gives, "권장" for the suggested internal deadlines. */
  source: "공고" | "권장" | "예상";
  withTime?: boolean;
}

/**
 * 준비 일정 for the 품의서: the notice's own dates and suggested internal deadlines
 * counted back from the close in business days (weekends and 공휴일 skipped). A
 * suggested deadline that is already past at `now` is left out.
 */
export function memoSchedule(bid: Bid, now: Date = new Date()): ScheduleItem[] {
  const close = new Date(bid.closeAt);
  const before = (days: number, hour: number) => kstDayStart(businessDayNumber(-days, close, KR_WEEKDAY_HOLIDAYS), hour).toISOString();
  const suggested: ScheduleItem[] = [
    ...(bid.method === "negotiation" ? [{ label: "제안서 최종본 완성", at: before(3, 18), source: "권장" as const }] : []),
    { label: "참여 결재 완료", at: before(2, 18), source: "권장" },
    { label: "전자입찰서 제출(마감 당일 접속 지연 대비)", at: before(1, 18), source: "권장" },
  ];
  const items: ScheduleItem[] = [
    ...(bid.questionAt ? [{ label: "질의 마감", at: bid.questionAt, source: "공고" as const, withTime: true }] : []),
    ...suggested.filter((s) => Date.parse(s.at) > now.getTime() && Date.parse(s.at) < close.getTime()),
    { label: bid.method === "negotiation" ? "제안서·입찰 마감" : "입찰 마감", at: bid.closeAt, source: "공고", withTime: true },
    { label: "개찰", at: bid.openAt, source: "공고", withTime: true },
    ...(bid.method === "negotiation"
      ? [{ label: "제안서 평가·협상", at: kstDayStart(businessDayNumber(3, new Date(bid.openAt), KR_WEEKDAY_HOLIDAYS)).toISOString(), source: "예상" as const }]
      : []),
  ];
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** "2026.12.22 18:00 · 권장": when, and where the date comes from. */
export function scheduleWhen(item: ScheduleItem): string {
  return `${item.withTime || item.source === "권장" ? fullDateTime(item.at) : fullDate(item.at)} · ${item.source}`;
}

/** 입찰-2026-4321: the year (KST) and the notice number's last four characters. */
export function memoDocNo(bidNo: string, now: Date = new Date()): string {
  return `입찰-${kstParts(now).year}-${bidNo.slice(-4)}`;
}

export function memoMarkdown(m: MatchResult, profile: Profile, opinion: string, docNo: string, now: Date = new Date(), plan: BidPlan = {}): string {
  const { bid } = m;
  const price = bid.estPrice === null ? "미공개" : `${formatWon(bid.estPrice)} (VAT 제외)`;
  const bidLine = memoBidLine(bid, plan);
  return [
    `# 입찰 참여 품의서`,
    `문서번호 ${docNo} · 기안일 ${fullDate(now)} · ${profile.companyName}`,
    ``,
    `| 항목 | 내용 |`,
    `| --- | --- |`,
    `| 사업명 | ${bid.title} |`,
    `| 발주기관 | ${bid.agency} |`,
    `| 공고번호 | ${bid.no}-${bid.ord} |`,
    `| 추정가격 | ${price} |`,
    `| 계약방법 | ${methodLabel(bid)}${bid.ratio ? ` (기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price})` : ""} |`,
    `| 입찰 마감 | ${fullDateTime(bid.closeAt)} |`,
    ...(bidLine ? [`| 투찰 기준(안) | ${bidLine} |`] : []),
    `| 판정 | ${VERDICT_LABEL[m.verdict]} |`,
    ``,
    `## 준비 일정`,
    ...memoSchedule(bid, now).map((s) => `- ${s.label}: ${scheduleWhen(s)}`),
    ``,
    `## 참가자격 검토`,
    ...m.checks.map((c) => `- ${c.requirement.title}: ${STATUS_LABEL[c.status]}. ${c.note}`),
    ``,
    ...(m.paperwork.length ? [`## 제출할 서약·확약서`, ...m.paperwork.map((r) => `- ${r.title}`), ``] : []),
    `## 검토 의견`,
    opinion,
    ``,
    `※ 입찰파일럿의 판정은 참고 자료입니다. 공고 원문과 첨부 문서를 확인한 뒤 결재하세요.`,
  ].join("\n");
}

/** File-name-safe stem from a notice number. */
export function fileStem(bidNo: string): string {
  return bidNo.replace(/[^0-9A-Za-z가-힣_-]/g, "_") || "notice";
}
