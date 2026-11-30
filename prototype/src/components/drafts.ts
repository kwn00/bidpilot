import type { MatchResult, Profile } from "../engine/types";
import { SIZE_LABEL, STATUS_LABEL, VERDICT_LABEL } from "../engine/match";
import { dateFromOffset, formatWon, fullDate, median } from "../engine/format";
import { qualificationBand } from "../engine/pricing";
import { METHOD_LABEL } from "./labels";

// Deterministic first drafts. They work with no AI at all; Claude, when the
// viewer allows it, rewrites them from the same facts.

/** True when the last syllable has a final consonant (받침), for 은/는, 이/가. */
function hasBatchim(word: string): boolean {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0;
}

function relevantRecords(m: MatchResult, profile: Profile) {
  const kw = new Set(m.bid.keywords);
  return profile.records
    .filter((r) => r.keywords.some((k) => kw.has(k)))
    .sort((a, b) => b.year - a.year || b.amount - a.amount)
    .slice(0, 3);
}

export function templateDraft(m: MatchResult, profile: Profile): string {
  const { bid } = m;
  const recs = relevantRecords(m, profile);
  const recLines = recs.length
    ? recs.map((r) => `  - ${r.title} (${r.agency}, ${r.year}년, ${formatWon(r.amount)})`).join("\n")
    : "  - [확인 필요] 유사 수행 실적";
  const isIncumbent = bid.competition.incumbent?.name === profile.companyName;

  if (bid.method === "negotiation") {
    return [
      `## 기술제안서 목차 초안`,
      `${bid.title} · ${bid.agency}`,
      ``,
      `### Ⅰ. 제안 개요`,
      `- 사업 이해: ${bid.summary}`,
      `- 제안의 특장점${isIncumbent ? ": 현재 수행 중인 사업의 운영 이력과 장애 이력 데이터를 바탕으로 한 개선안" : ": [확인 필요] 차별화 포인트 3가지"}`,
      ``,
      `### Ⅱ. 제안사 일반`,
      `- 회사 개요: ${profile.companyName}, ${SIZE_LABEL[profile.size]}, ${profile.region} 소재`,
      `- 유사 수행 실적`,
      recLines,
      ``,
      `### Ⅲ. 사업 수행 부문`,
      ...bid.scope.map((s) => `- ${s} 수행 방안`),
      `- 장애 대응 체계와 서비스 수준(SLA) 관리`,
      `- 보안 및 개인정보 보호 대책`,
      ``,
      `### Ⅳ. 사업 관리 부문`,
      `- 수행 조직과 투입 인력: [확인 필요] 인력 명단과 자격`,
      `- 품질 보증과 보고 체계`,
      ``,
      `### Ⅴ. 사업 지원 부문`,
      `- 교육과 기술 이전`,
      `- 하자보수와 인수인계`,
    ].join("\n");
  }

  const band = qualificationBand(bid.basePrice ?? bid.estPrice * 1.1, bid.lowerRate ?? 89.995, bid.localGov);
  const dp = bid.requirements.find((r) => r.rule.type === "directProduction");
  const smallOnly = bid.requirements.some((r) => r.rule.type === "companySize" && !r.rule.allowed.includes("medium"));
  return [
    `## 적격심사 준비 목록`,
    `${bid.title} · ${bid.agency}`,
    ``,
    `### 제출 서류(공고문 적격심사 기준과 제출 기한을 최종 확인)`,
    `- 적격심사 자료 제출서`,
    `- 이행실적 증명서`,
    recLines,
    `- 경영상태: 신용평가등급 확인서(현재 ${profile.creditGrade || "[확인 필요]"})`,
    smallOnly
      ? `- 중소기업·소상공인 확인서(소기업·소상공인 확인, 중소기업현황정보시스템 발급)`
      : `- 중소기업 확인서(중소기업현황정보시스템 발급)`,
    `- 신인도 가·감점 증빙(해당 시)`,
    ``,
    `### 참가자격 확인`,
    dp && dp.rule.type === "directProduction" ? `- 직접생산확인 증명서(${dp.rule.product}) 유효기간` : `- 공고문의 참가자격 요건`,
    ``,
    `### 투찰 메모`,
    `- 기초금액 ${formatWon(bid.basePrice ?? 0)}, 낙찰하한율 ${(bid.lowerRate ?? 0).toFixed(3)}%`,
    `- 낙찰하한가 범위 ${formatWon(band.floorMin)} ~ ${formatWon(band.floorMax)}`,
    `- 입찰 마감 ${fullDate(dateFromOffset(bid.closeOffset))}, 개찰 ${fullDate(dateFromOffset(bid.openOffset))}`,
  ].join("\n");
}

export function draftPrompt(m: MatchResult, profile: Profile): string {
  const { bid } = m;
  const facts = {
    공고명: bid.title,
    발주기관: bid.agency,
    계약방법: METHOD_LABEL[bid.method],
    배점: bid.ratio ? `기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price}` : undefined,
    추정가격: formatWon(bid.estPrice),
    사업요약: bid.summary,
    과업범위: bid.scope,
    참가자격: m.checks.map((c) => `${c.requirement.title}: ${STATUS_LABEL[c.status]} (${c.note}) / 원문: ${c.requirement.source.quote}`),
    현수행사: bid.competition.incumbent
      ? `${bid.competition.incumbent.name} (${bid.competition.incumbent.period}, ${bid.competition.incumbent.years}년 연속)`
      : "정보 없음",
    우리회사: {
      회사명: profile.companyName,
      규모: SIZE_LABEL[profile.size],
      소재지: profile.region,
      실적: profile.records.map((r) => `${r.title} / ${r.agency} / ${r.year} / ${formatWon(r.amount)}`),
    },
  };
  const task =
    bid.method === "negotiation"
      ? "기술제안서 목차를 장(Ⅰ~Ⅴ)과 절 수준으로 쓰고, 각 장 아래에 평가위원이 확인할 핵심 메시지를 1~2개씩 붙여 주세요. 마지막에 '수주 전략 3가지'를 짧게 덧붙이세요."
      : "적격심사 공고입니다. 제출 서류 준비 목록과, 투찰 전에 확인할 사항 5가지를 써 주세요. 투찰 금액을 추천하지는 마세요.";
  return [
    "당신은 한국 공공 소프트웨어 사업 입찰을 돕는 실무 전문가입니다.",
    task,
    "규칙:",
    "- 아래 사실만 사용하세요. 주어지지 않은 실적, 인력, 인증, 수치는 만들지 말고 [확인 필요]로 표시하세요.",
    "- 한국어 Markdown으로, 제목(##, ###)과 글머리표만 쓰세요. 표와 인사말은 쓰지 마세요.",
    "- 전체 900자 안팎으로 간결하게 쓰세요.",
    "",
    "사실(JSON):",
    JSON.stringify(facts, null, 1),
  ].join("\n");
}

export function memoOpinion(m: MatchResult, profile: Profile): string {
  const { bid, verdict, checks } = m;
  const pass = checks.filter((c) => c.status === "pass").length;
  const unknown = checks.filter((c) => c.status === "unknown");
  const fail = checks.filter((c) => c.status === "fail");
  const inc = bid.competition.incumbent;
  const bidders = bid.competition.pastBidders;
  const avg = bidders.length ? bidders.reduce((a, b) => a + b, 0) / bidders.length : null;
  const parts: string[] = [];
  parts.push(`참가자격 ${checks.length}개 항목 중 ${pass}개를 충족합니다.`);
  if (fail.length) {
    parts.push(`등록된 프로필 기준으로 ${fail.map((f) => f.requirement.title).join(", ")} 요건을 충족하지 못해 참가자격이 없습니다.`);
  }
  if (unknown.length) {
    const titles = unknown.map((u) => u.requirement.title).join(", ");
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
    parts.push(`과거 1·2위 기술점수 차이 중앙값이 ${g.toFixed(2)}점이라 가격점수(배점 ${bid.ratio?.price ?? 10}점)도 당락에 영향을 줄 수 있습니다.`);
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

export function memoMarkdown(m: MatchResult, profile: Profile, opinion: string, docNo: string): string {
  const { bid } = m;
  return [
    `# 입찰 참여 품의서`,
    `문서번호 ${docNo} · 기안일 ${fullDate(new Date())} · ${profile.companyName}`,
    ``,
    `| 항목 | 내용 |`,
    `| --- | --- |`,
    `| 사업명 | ${bid.title} |`,
    `| 발주기관 | ${bid.agency} |`,
    `| 공고번호 | ${bid.no}-${bid.ord} |`,
    `| 추정가격 | ${formatWon(bid.estPrice)} (VAT 제외) |`,
    `| 계약방법 | ${METHOD_LABEL[bid.method]}${bid.ratio ? ` (기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price})` : ""} |`,
    `| 입찰 마감 | ${fullDate(dateFromOffset(bid.closeOffset))} |`,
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
