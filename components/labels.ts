// Display helpers shared by server and client components. Pure: no hooks, no I/O.

import type { Bid, MatchResult, RequirementsStatus } from "@/lib/domain/types";
import { METHOD_LABEL, METHOD_SHORT } from "@/lib/domain/match";
import { formatWon } from "@/lib/domain/format";

/** 협상에 의한 계약 / 적격심사 / the published 계약방법명 for anything else. */
export function methodLabel(bid: Pick<Bid, "method" | "contractMethodName">): string {
  if (bid.method === "other") return bid.contractMethodName?.trim() || METHOD_LABEL.other;
  return METHOD_LABEL[bid.method];
}

/** Short form for card meta lines. */
export function methodShort(bid: Pick<Bid, "method" | "contractMethodName">): string {
  if (bid.method === "other") return bid.contractMethodName?.trim() || METHOD_SHORT.other;
  return METHOD_SHORT[bid.method];
}

/** 2억 4,000만원, or 미공개 when the notice does not publish the amount. */
export function money(won: number | null | undefined): string {
  return won === null || won === undefined || !Number.isFinite(won) ? "미공개" : formatWon(won);
}

/** Short tag for a card whose attachments were not read (null once extracted). */
export function requirementsTag(status: RequirementsStatus): string | null {
  switch (status) {
    case "pending":
    case "api_only":
      return "첨부 분석 대기";
    case "failed":
    case "unsupported":
      return "첨부 직접 확인";
    case "extracted":
      return null;
  }
}

/** One or two sentences for the detail page while the attachments are not structured. */
export function requirementsNote(status: RequirementsStatus, attachmentCount: number): string | null {
  if (attachmentCount === 0 && (status === "failed" || status === "unsupported")) {
    return "나라장터 공고 데이터에 첨부 문서가 없어요. 마감 전에 첨부가 올라오면 자동으로 분석해요. 참가자격은 공고 원문에서 직접 확인해 주세요.";
  }
  switch (status) {
    case "pending":
      return "첨부 문서 분석 대기 중이에요. 분석이 끝나면 실적, 기업 규모 같은 자격 요건이 추가되고 판정이 바뀔 수 있어요.";
    case "api_only":
      return "공고 데이터의 업종·지역 조건만 확인했어요. 첨부 문서 분석 대기 중이라 판정이 바뀔 수 있어요.";
    case "failed":
      return "첨부 문서를 자동으로 읽지 못했어요. 공고 원문의 참가자격을 직접 확인해 주세요.";
    case "unsupported":
      return "자동으로 읽을 수 없는 형식의 첨부 문서예요. 공고 원문의 참가자격을 직접 확인해 주세요.";
    case "extracted":
      return null;
  }
}

export function verdictCounts(matches: MatchResult[]): { go: number; check: number; no: number } {
  const out = { go: 0, check: 0, no: 0 };
  for (const m of matches) out[m.verdict]++;
  return out;
}

/** Only http(s) links from collected data are rendered as links. */
export function safeHref(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Avatar letter for a company name: ㈜솔마루소프트 → 솔. */
export function companyInitial(name: string): string {
  return name.replace(/[㈜()\s]/g, "").slice(0, 1) || "?";
}

/**
 * A requirement title without a trailing "확인", "확인 필요" or "확인 요망":
 * titles read from documents often end that way ("기술지원확약서 확인 필요"),
 * and the screens add their own "확인 필요".
 */
export function titleStem(title: string): string {
  // A bare "확인" only after a space: "직접생산확인" is a name, not an instruction.
  return title.replace(/(?:\s+확인|\s*확인\s*(?:필요|요망|요함))\s*$/, "").trim() || title.trim();
}

/** "<title> 확인 필요", said once even when the title already ends that way. */
export function needsCheckLabel(title: string): string {
  return `${titleStem(title)} 확인 필요`;
}

export const G2B_HOME = "https://www.g2b.go.kr";
