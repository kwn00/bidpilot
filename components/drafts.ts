// Deterministic first drafts. They work with no AI at all; Claude, when it is
// available, rewrites them on the server from the same facts
// (POST /api/ai/draft, /api/ai/memo). Pure: safe on server and client.
//
// Live notices may lack 추정가격, 기초금액, 과업 범위 or competition data, so
// every line here has a fallback instead of printing NaN or "undefined".

import type { MatchResult, Profile } from "@/lib/domain/types";
import { SIZE_LABEL, STATUS_LABEL, VERDICT_LABEL, regionLabel } from "@/lib/domain/match";
import { formatWon, fullDate, fullDateTime, kstParts, median } from "@/lib/domain/format";
import { DEFAULT_LOWER_RATE, assumedBasePrice, qualificationBand } from "@/lib/domain/pricing";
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
        ? `- 기초금액 ${formatWon(base.value)}${base.assumed ? `(미수집, 추정가격 × 1.1로 가정)` : ""}, 낙찰하한율 ${rate.toFixed(3)}%${bid.lowerRate === undefined ? "(공고에 없어 가정)" : ""}`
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

/** 입찰-2026-4321: the year (KST) and the notice number's last four characters. */
export function memoDocNo(bidNo: string, now: Date = new Date()): string {
  return `입찰-${kstParts(now).year}-${bidNo.slice(-4)}`;
}

export function memoMarkdown(m: MatchResult, profile: Profile, opinion: string, docNo: string, now: Date = new Date()): string {
  const { bid } = m;
  const price = bid.estPrice === null ? "미공개" : `${formatWon(bid.estPrice)} (VAT 제외)`;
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
    `| 판정 | ${VERDICT_LABEL[m.verdict]} |`,
    ``,
    `## 참가자격 검토`,
    ...m.checks.map((c) => `- ${c.requirement.title}: ${STATUS_LABEL[c.status]}. ${c.note}`),
    ``,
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
