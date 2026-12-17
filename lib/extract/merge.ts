// Merge rule: the collector's API requirements + what the model read from
// the attachments → the requirements stored on the notice. Pure: no I/O.
//
// - API items (source.kind "api": 면허제한정보, 참가가능지역정보) are kept as
//   they are. Attachment items from an earlier extraction are replaced.
// - The model's companySize / directProduction / record / credit / manual
//   items are added.
// - The model's license / region items are used only when the API has no
//   item of that type. When the API has one and the document says the same,
//   the document item is dropped; when it says something different, an item
//   quoting the document is added that keeps the verdict at 확인필요 until
//   someone reads both: a licenseCheck for 업종 (settled when the company
//   holds every code the document names), a manual item for 지역.
// - The model's general items (공통 조항) are kept once per clause.
// - Anything that makes the reading incomplete adds one manual item, so a
//   notice never becomes 참여가능 on a partial reading: attachments we could
//   not read that probably hold eligibility text, text cut at the length cap,
//   model items we had to drop, or no 참가자격 clause found at all.

import type { Requirement, RequirementRule } from "../domain/types";
import { parseRequirements } from "../db/mappers";
import type { ExtractedDoc, FileOutcome } from "./types";
import { toRequirement, type ValidationResult } from "./schema";
import { looksImportant } from "./select";

const ATTACHMENT_LABEL = "첨부 문서";

function marker(id: string, title: string, reason: string, quote: string): Requirement {
  return { id, title, rule: { type: "manual", reason }, source: { kind: "attachment", label: ATTACHMENT_LABEL, quote } };
}

/** Same license codes, or the same allowed regions (order-insensitive). */
export function sameRule(a: RequirementRule, b: RequirementRule): boolean {
  if (a.type === "license" && b.type === "license") {
    return a.anyOf.length === b.anyOf.length && a.anyOf.every((c) => b.anyOf.includes(c));
  }
  if (a.type === "region" && b.type === "region") {
    if (a.allowed === "nationwide" || b.allowed === "nationwide") return a.allowed === b.allowed;
    const x = a.allowed;
    const y = b.allowed;
    return x.length === y.length && x.every((r) => y.includes(r));
  }
  return false;
}

/** API items to keep from the stored requirements (and the "unreadable" marker, if the mapper added one). */
export function apiRequirements(stored: unknown): Requirement[] {
  return parseRequirements(stored).filter((r) => r.source.kind === "api" || r.id === "requirements-invalid");
}

/** The type an API item restricts: license items include the collector's license-combo / unreadable-code manual items. */
function apiType(r: Requirement): "license" | "region" | null {
  if (r.rule.type === "license" || r.id === "license" || r.id === "license-combo") return "license";
  if (r.rule.type === "region" || r.id === "region") return "region";
  return null;
}

export interface MergeInput {
  /** bids.requirements as stored (the collector's API items). */
  stored: unknown;
  validation: ValidationResult;
  /** The documents the model read, in the order it saw them. */
  docs: readonly ExtractedDoc[];
  /** Every attachment's outcome, read or not. */
  files: readonly FileOutcome[];
  /**
   * True when the documents had to be excerpted to fit the input cap and a
   * passage with an eligibility keyword was left out (excerpt.ts `missed`).
   */
  truncated: boolean;
}

export function mergeRequirements(input: MergeInput): Requirement[] {
  const { validation, docs, files } = input;
  const api = apiRequirements(input.stored);
  const out: Requirement[] = [...api];
  const used = new Set(out.map((r) => r.id));
  const nextId = (base: string) => {
    let id = `x-${base}`;
    for (let n = 2; used.has(id); n++) id = `x-${base}-${n}`;
    used.add(id);
    return id;
  };

  for (const item of validation.requirements) {
    const fileName = docs[item.doc]?.name ?? ATTACHMENT_LABEL;
    const type = item.rule.type;
    if (type === "license" || type === "region") {
      const existing = api.filter((r) => apiType(r) === type);
      if (existing.length === 0) {
        out.push(toRequirement(item, nextId(type), fileName));
        continue;
      }
      if (existing.some((r) => sameRule(r.rule, item.rule))) continue;
      const what = type === "license" ? "업종(면허) 조건" : "참가 가능 지역";
      const extra = toRequirement(item, nextId(`${type}-doc`), fileName);
      const reason = `첨부 문서의 ${what}이 공고 데이터와 다름. 공고문에서 확인`;
      out.push({
        ...extra,
        title: `${what}(첨부 문서)`,
        // A document that words the 업종 differently (often "1468과 0036을 모두" as one
        // item per code) is settled when the company holds every code it names.
        rule: item.rule.type === "license" ? { type: "licenseCheck", codes: item.rule.anyOf, reason } : { type: "manual", reason },
      });
      continue;
    }
    if (item.rule.type === "general") {
      const clause = item.rule.clause;
      // One item per 공통 조항, even when the model listed a clause twice.
      if (out.some((r) => r.rule.type === "general" && r.rule.clause === clause)) continue;
      out.push(toRequirement(item, nextId(`general-${clause}`), fileName));
      continue;
    }
    const base = type === "companySize" ? "size" : type === "directProduction" ? "dp" : type;
    out.push(toRequirement(item, nextId(base), fileName));
  }

  // ---- completeness markers ----
  const unread = files.filter((f) => f.status !== "ok" && (f.status !== "skipped" || looksImportant(f.name)));
  if (unread.length > 0) {
    const names = unread.map((f) => f.name).slice(0, 4).join(", ");
    out.push(
      marker(
        nextId("unread"),
        "읽지 못한 첨부 문서",
        "첨부 문서 일부를 자동으로 읽지 못함. 해당 문서의 참가자격 확인",
        `자동으로 읽지 못한 첨부: ${names}${unread.length > 4 ? ` 외 ${unread.length - 4}개` : ""}`,
      ),
    );
  }
  if (input.truncated) {
    out.push(marker(nextId("truncated"), "문서 일부만 분석", "첨부 문서가 길어 참가자격 관련 부분 일부를 분석하지 못함. 나머지 참가자격은 원문에서 확인", "첨부 문서가 길어 참가자격 관련 부분 일부를 자동으로 분석하지 못했습니다."));
  }
  if (validation.dropped > 0) {
    out.push(
      marker(nextId("dropped"), "확인하지 못한 추출 항목", "자동 추출한 참가자격 일부를 원문에서 확인하지 못함. 공고문에서 확인", `원문 인용을 확인하지 못한 항목 ${validation.dropped}개를 제외했습니다.`),
    );
  }
  if (!validation.eligibilityFound) {
    out.push(marker(nextId("no-clause"), "참가자격 조항", "첨부 문서에서 참가자격 조항을 찾지 못함. 공고 원문에서 확인", "읽은 첨부 문서에서 입찰참가자격 조항을 찾지 못했습니다."));
  }
  return out;
}

/** Title keywords first (the collector's), then the model's, at most 12. */
export function mergeKeywords(existing: readonly string[], extracted: readonly string[], max = 12): string[] {
  const out: string[] = [];
  for (const k of [...existing, ...extracted]) {
    const t = k.trim();
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, max);
}
