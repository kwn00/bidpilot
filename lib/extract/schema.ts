// The extraction model's output: the JSON schema it must follow, and the
// validation that turns it into domain requirements. Pure: no I/O.
//
// Two layers:
// 1. OUTPUT_SCHEMA is sent as the structured-output format. It is
//    deliberately loose (no length or range limits, which the API does not
//    enforce anyway) so a single odd field never voids the whole answer.
// 2. validateExtraction() checks each requirement on its own with stricter
//    rules, normalizes values to what the engine (lib/domain/match.ts)
//    compares, checks that the quote really appears in a document, and drops
//    or downgrades what does not hold. Counts of both are returned so the
//    merge step can keep the verdict at 확인필요.

import { z } from "zod";
import type { CompanySize, Requirement, RequirementRule } from "../domain/types";
import { CREDIT_GRADES, GENERAL_CLAUSES, REGIONS, regionOf } from "../domain/match";
import { cutAt, findQuote, widenQuote } from "./text";

// ---- what the model returns ---------------------------------------------------------

const ruleOut = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("license"),
    // Not "anyOf" (the domain name): a JSON Schema keyword as a property name invites trouble.
    codes: z.array(z.string()).describe("4자리 업종코드만(예: 1468). 공고문에 코드가 없으면 manual로"),
  }),
  z.object({
    type: z.literal("region"),
    allowed: z.array(z.string()).describe('시·도 이름(예: 서울특별시, 경기도). 제한 없음은 ["전국"]'),
  }),
  z.object({
    type: z.literal("companySize"),
    allowed: z.array(z.enum(["micro", "small", "medium", "large"])).describe("참가할 수 있는 기업 규모"),
  }),
  z.object({
    type: z.literal("directProduction"),
    product: z.string().describe("직접생산확인 세부품명, 문서 표기 그대로(예: 정보시스템유지관리서비스)"),
  }),
  z.object({
    type: z.literal("record"),
    keywords: z.array(z.string()).describe("실적으로 인정되는 사업 분야를 나타내는 짧은 명사(예: 유지관리, 홈페이지)"),
    minAmount: z.number().describe("최소 금액(원). 금액 기준이 없으면 0"),
    withinYears: z.number().describe("최근 몇 년 이내 실적인지(정수)"),
  }),
  z.object({
    type: z.literal("credit"),
    minGrade: z.string().describe("최소 신용평가등급(예: BBB-)"),
  }),
  z.object({
    type: z.literal("general"),
    clause: z.enum(GENERAL_CLAUSES).describe("공통 조항의 종류. 정의는 시스템 프롬프트의 general 항목"),
  }),
  z.object({
    type: z.literal("manual"),
    reason: z.string().describe("자동 판정할 수 없는 이유와 확인할 내용, 한 문장"),
  }),
]);

const requirementOut = z.object({
  title: z.string().describe("짧은 항목명(예: 중소기업자간 경쟁, 직접생산확인, 수행 실적, 부정당업자 제재)"),
  rule: ruleOut,
  source: z.object({
    label: z.string().describe("파일 이름과 조항·쪽(예: 입찰공고문.hwp 제3조 2항)"),
    quote: z.string().describe("근거 문장. 문서에서 글자 그대로 복사"),
  }),
});

export const OUTPUT_SCHEMA = z.object({
  eligibilityFound: z.boolean().describe("문서에 입찰참가자격 조항이 있으면 true"),
  requirements: z.array(requirementOut),
  summary: z.string().describe("사업 요약 1~2문장"),
  scope: z.array(z.string()).describe("주요 과업 6개 이하, 짧은 명사구"),
  keywords: z.array(z.string()).describe("사업 분야 키워드 8개 이하"),
});

export type ModelOutput = z.infer<typeof OUTPUT_SCHEMA>;

// ---- strict per-item validation ----------------------------------------------------------

export const LIMITS = {
  title: 40,
  label: 120,
  quote: 600,
  reason: 160,
  summary: 280,
  scopeItems: 6,
  scopeItem: 80,
  keywords: 8,
  keyword: 20,
} as const;

const line = (s: string) => s.replace(/\s+/g, " ").trim();

const SIZES: readonly CompanySize[] = ["micro", "small", "medium", "large"];

/** A validated requirement from the documents, before ids are assigned. */
export interface ExtractedRequirement {
  title: string;
  rule: RequirementRule;
  label: string;
  quote: string;
  /** Index of the document the quote was found in. */
  doc: number;
}

export interface ValidationResult {
  eligibilityFound: boolean;
  requirements: ExtractedRequirement[];
  summary: string;
  scope: string[];
  keywords: string[];
  /** Items dropped: malformed, or the quote is not in any document. */
  dropped: number;
  /** Items whose rule could not be used as given and became `manual`. */
  downgraded: number;
}

const manual = (reason: string): RequirementRule => ({ type: "manual", reason: line(reason).slice(0, LIMITS.reason) || "공고문에서 확인 필요" });

/**
 * Wording of limits that depend on the ordering agency (이해충돌방지법 수의계약 제한,
 * 수의계약 배제사유, ties to its officials or 지방의원): never settled from the profile.
 */
const AGENCY_SPECIFIC = /이해\s*충돌|배제\s*사유|친족|가족|지방\s*의원/;

/**
 * The model's rule in the exact shape the engine compares, or a manual rule
 * when a value would make the engine answer wrongly (e.g. 업종 names instead
 * of codes would turn every profile into 미충족).
 */
export function normalizeRule(rule: z.infer<typeof ruleOut>): { rule: RequirementRule; downgraded: boolean } {
  switch (rule.type) {
    case "license": {
      const given = rule.codes.map((c) => c.trim()).filter(Boolean);
      const codes = [...new Set(given.filter((c) => /^\d{4}$/.test(c)))];
      if (codes.length === 0 || given.some((c) => !/^\d{4}$/.test(c))) {
        return { rule: manual("업종 제한을 업종코드로 읽지 못함. 공고문에서 업종 확인"), downgraded: true };
      }
      return { rule: { type: "license", anyOf: codes }, downgraded: false };
    }
    case "region": {
      const names = rule.allowed.map(line).filter(Boolean);
      if (names.length === 0 || names.some((n) => n === "전국" || /제한\s*없음/.test(n))) {
        return { rule: { type: "region", allowed: "nationwide" }, downgraded: false };
      }
      const allowed = [...new Set(names.map((n) => {
        const short = regionOf(n);
        return short && REGIONS.includes(short) ? short : n;
      }))];
      return { rule: { type: "region", allowed }, downgraded: false };
    }
    case "companySize": {
      const allowed = SIZES.filter((s) => rule.allowed.includes(s));
      if (allowed.length === 0) return { rule: manual("기업 규모 제한을 해석하지 못함. 공고문에서 확인"), downgraded: true };
      return { rule: { type: "companySize", allowed }, downgraded: false };
    }
    case "directProduction": {
      // 세부품명 are written without spaces; the profile stores them that way.
      const product = rule.product.replace(/\s+/g, "").replace(/^[「『"']|[」』"']$/g, "");
      if (!product) return { rule: manual("직접생산확인 품명을 읽지 못함. 공고문에서 확인"), downgraded: true };
      return { rule: { type: "directProduction", product }, downgraded: false };
    }
    case "record": {
      const keywords = [...new Set(rule.keywords.map(line).filter(Boolean))].slice(0, 6);
      const years = Math.round(rule.withinYears);
      const amount = Math.round(rule.minAmount);
      if (keywords.length === 0 || !Number.isFinite(years) || years < 1 || years > 20 || !Number.isFinite(amount) || amount < 0) {
        return { rule: manual("실적 요건(분야, 기간, 금액)을 해석하지 못함. 공고문에서 확인"), downgraded: true };
      }
      return { rule: { type: "record", keywords, minAmount: amount, withinYears: years }, downgraded: false };
    }
    case "credit": {
      const grade = rule.minGrade
        .replace(/\s+/g, "")
        .replace(/이상$/, "")
        .replace(/[−–－]/g, "-")
        .toUpperCase()
        .replace(/^([A-D]{1,3})$/, (g) => (CREDIT_GRADES.includes(g) ? g : `${g}0`));
      if (!CREDIT_GRADES.includes(grade)) return { rule: manual(`신용평가등급 기준(${line(rule.minGrade).slice(0, 20)})을 해석하지 못함. 공고문에서 확인`), downgraded: true };
      return { rule: { type: "credit", minGrade: grade }, downgraded: false };
    }
    case "general":
      return { rule: { type: "general", clause: rule.clause }, downgraded: false };
    case "manual":
      return { rule: manual(rule.reason), downgraded: false };
  }
}

const itemSchema = z.object({
  title: z.string(),
  rule: ruleOut,
  source: z.object({ label: z.string(), quote: z.string() }),
});

const topSchema = z.object({
  eligibilityFound: z.boolean().catch(false),
  requirements: z.array(z.unknown()).catch([]),
  summary: z.string().catch(""),
  scope: z.array(z.unknown()).catch([]),
  keywords: z.array(z.unknown()).catch([]),
});

const strings = (v: readonly unknown[], max: number, each: number) =>
  [...new Set(v.filter((x): x is string => typeof x === "string").map(line).filter(Boolean).map((x) => x.slice(0, each)))].slice(0, max);

/**
 * Validate the model's JSON against the documents it read. Returns null
 * when the value is not an object at all. `documents` are the full texts
 * (quotes are looked up in them, see text.ts findQuote).
 */
export function validateExtraction(value: unknown, documents: readonly string[]): ValidationResult | null {
  const top = topSchema.safeParse(value);
  if (!top.success) return null;
  const out: ValidationResult = {
    eligibilityFound: top.data.eligibilityFound,
    requirements: [],
    summary: line(top.data.summary).slice(0, LIMITS.summary),
    scope: strings(top.data.scope, LIMITS.scopeItems, LIMITS.scopeItem),
    keywords: strings(top.data.keywords, LIMITS.keywords, LIMITS.keyword),
    dropped: 0,
    downgraded: 0,
  };
  for (const raw of top.data.requirements) {
    const item = itemSchema.safeParse(raw);
    if (!item.success) {
      out.dropped++;
      continue;
    }
    const quote = item.data.source.quote.trim();
    const doc = findQuote(quote, documents);
    if (doc === -1) {
      out.dropped++;
      continue;
    }
    const title = line(item.data.title).slice(0, LIMITS.title);
    if (!title) {
      out.dropped++;
      continue;
    }
    let { rule, downgraded } = normalizeRule(item.data.rule);
    if (rule.type === "general" && rule.clause === "disqualification" && AGENCY_SPECIFIC.test(quote)) {
      // The prompt keeps these manual; filed under the profile-wide clause, one would pass from the profile.
      rule = manual("발주기관과의 관계에 따라 달라지는 수의계약 제한. 해당 여부를 공고문에서 확인");
      downgraded = true;
    }
    if (downgraded) out.downgraded++;
    out.requirements.push({
      title,
      rule,
      label: line(item.data.source.label).slice(0, LIMITS.label),
      quote: quote.length > LIMITS.quote ? `${cutAt(quote, LIMITS.quote).trimEnd()}…` : widenQuote(quote, documents[doc], LIMITS.quote),
      doc,
    });
  }
  return out;
}

/** The domain Requirement for a validated item, with the source file named in the label. */
export function toRequirement(item: ExtractedRequirement, id: string, fileName: string): Requirement {
  const label = item.label.includes(fileName) ? item.label : line(`${fileName} ${item.label}`);
  return { id, title: item.title, rule: item.rule, source: { kind: "attachment", label: label.slice(0, LIMITS.label + 40), quote: item.quote } };
}
