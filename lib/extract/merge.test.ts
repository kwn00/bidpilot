import { describe, expect, it } from "vitest";
import type { Requirement } from "../domain/types";
import { toJson } from "../db/mappers";
import { matchBid } from "../domain/match";
import { demoProfile, getDemoData } from "../demo";
import { mergeKeywords, mergeRequirements, sameRule } from "./merge";
import type { ExtractedRequirement, ValidationResult } from "./schema";
import type { ExtractedDoc, FileOutcome } from "./types";

const API: Requirement[] = [
  { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자(컴퓨터관련서비스사업)/1468" } },
  { id: "region", title: "참가 가능 지역", rule: { type: "region", allowed: "nationwide" }, source: { kind: "api", label: "참가가능지역정보", quote: "전국" } },
];
const OLD_ATTACHMENT: Requirement = { id: "x-size", title: "옛 추출", rule: { type: "manual", reason: "old" }, source: { kind: "attachment", label: "a", quote: "b" } };

const docs: ExtractedDoc[] = [{ name: "입찰공고문.hwp", kind: "hwp", text: "..." }];
const okFile: FileOutcome = { name: "입찰공고문.hwp", url: "https://www.g2b.go.kr/f1", status: "ok", kind: "hwp", chars: 3 };

const ex = (rule: ExtractedRequirement["rule"], title = "항목"): ExtractedRequirement => ({ title, rule, label: "제3조", quote: `${title} 원문`, doc: 0 });

const validation = (requirements: ExtractedRequirement[], extra: Partial<ValidationResult> = {}): ValidationResult => ({
  eligibilityFound: true,
  requirements,
  summary: "",
  scope: [],
  keywords: [],
  dropped: 0,
  downgraded: 0,
  ...extra,
});

describe("mergeRequirements", () => {
  it("keeps API items, replaces earlier attachment items and adds the new ones with unique ids", () => {
    const out = mergeRequirements({
      stored: toJson([...API, OLD_ATTACHMENT]),
      validation: validation([
        ex({ type: "companySize", allowed: ["micro", "small", "medium"] }, "중소기업자간 경쟁"),
        ex({ type: "record", keywords: ["유지관리"], minAmount: 1e8, withinYears: 3 }, "수행 실적"),
        ex({ type: "manual", reason: "공동수급 확인" }, "공동수급"),
        ex({ type: "manual", reason: "인력 확인" }, "인력"),
      ]),
      docs,
      files: [okFile],
      truncated: false,
    });
    expect(out.map((r) => r.id)).toEqual(["license", "region", "x-size", "x-record", "x-manual", "x-manual-2"]);
    expect(out.find((r) => r.title === "옛 추출")).toBeUndefined();
    expect(out[2].source).toEqual({ kind: "attachment", label: "입찰공고문.hwp 제3조", quote: "중소기업자간 경쟁 원문" });
  });

  it("drops a document license/region that matches the API and flags one that differs", () => {
    const out = mergeRequirements({
      stored: toJson(API),
      validation: validation([ex({ type: "license", anyOf: ["1468"] }, "업종"), ex({ type: "region", allowed: ["서울"] }, "지역")]),
      docs,
      files: [okFile],
      truncated: false,
    });
    expect(out.slice(0, 2)).toEqual(API);
    expect(out).toHaveLength(3);
    expect(out[2]).toMatchObject({ id: "x-region-doc", title: "참가 가능 지역(첨부 문서)", rule: { type: "manual" }, source: { kind: "attachment", quote: "지역 원문" } });
  });

  it("a document that lists the API's 업종 one per item becomes licenseCheck items, settled by holding them", () => {
    const both: Requirement = { ...API[0], rule: { type: "license", anyOf: ["0036", "1468"] }, source: { ...API[0].source, quote: "정보통신공사업/0036 · 소프트웨어사업자/1468" } };
    const out = mergeRequirements({
      stored: toJson([both, API[1]]),
      validation: validation([ex({ type: "license", anyOf: ["1468"] }, "SW사업자"), ex({ type: "license", anyOf: ["0036"] }, "정보통신공사업")]),
      docs,
      files: [okFile],
      truncated: false,
    });
    const reason = "첨부 문서의 업종(면허) 조건이 공고 데이터와 다름. 공고문에서 확인";
    expect(out.slice(2).map((r) => [r.id, r.title, r.rule])).toEqual([
      ["x-license-doc", "업종(면허) 조건(첨부 문서)", { type: "licenseCheck", codes: ["1468"], reason }],
      ["x-license-doc-2", "업종(면허) 조건(첨부 문서)", { type: "licenseCheck", codes: ["0036"], reason }],
    ]);
    const bid = { ...getDemoData().bids[0], requirements: out, requirementsStatus: "extracted" as const };
    const holdsBoth = { ...demoProfile(), licenses: [{ code: "1468", name: "SW" }, { code: "0036", name: "정보통신공사업" }] };
    expect(matchBid(bid, holdsBoth).verdict).toBe("go");
    expect(matchBid(bid, { ...holdsBoth, licenses: [{ code: "1468", name: "SW" }] }).verdict).toBe("check");
  });

  it("keeps one item per 공통 조항 clause", () => {
    const out = mergeRequirements({
      stored: toJson(API),
      validation: validation([
        ex({ type: "general", clause: "disqualification" }, "부정당업자 제재"),
        ex({ type: "general", clause: "disqualification" }, "조세포탈 제한"),
        ex({ type: "general", clause: "jointBanned" }, "공동수급 불가"),
      ]),
      docs,
      files: [okFile],
      truncated: false,
    });
    expect(out.slice(2).map((r) => [r.id, r.title])).toEqual([
      ["x-general-disqualification", "부정당업자 제재"],
      ["x-general-jointBanned", "공동수급 불가"],
    ]);
  });

  it("uses the document's license/region when the API has none", () => {
    const out = mergeRequirements({
      stored: [],
      validation: validation([ex({ type: "license", anyOf: ["1468", "0036"] }, "업종"), ex({ type: "region", allowed: ["부산"] }, "지역")]),
      docs,
      files: [okFile],
      truncated: false,
    });
    expect(out.map((r) => [r.id, r.rule.type])).toEqual([
      ["x-license", "license"],
      ["x-region", "region"],
    ]);
  });

  it("adds manual items for anything that makes the reading incomplete", () => {
    const files: FileOutcome[] = [
      okFile,
      { name: "제안요청서.pdf", url: "u2", status: "unsupported", error: "스캔" },
      { name: "첨부서류.zip", url: "u3", status: "skipped" },
      { name: "가격산출서식.xlsx", url: "u4", status: "skipped" },
    ];
    const out = mergeRequirements({ stored: toJson(API), validation: validation([], { dropped: 2, eligibilityFound: false }), docs, files, truncated: true });
    const ids = out.map((r) => r.id);
    expect(ids).toEqual(["license", "region", "x-unread", "x-truncated", "x-dropped", "x-no-clause"]);
    const unread = out[2];
    expect(unread.source.quote).toContain("제안요청서.pdf");
    expect(unread.source.quote).toContain("첨부서류.zip");
    expect(unread.source.quote).not.toContain("가격산출서식.xlsx");
    expect(out.slice(2).every((r) => r.rule.type === "manual")).toBe(true);
  });

  it("can never turn a notice 참여가능 when the reading was incomplete", () => {
    const bid = { ...getDemoData().bids[0] };
    const profile = demoProfile();
    const complete = mergeRequirements({ stored: toJson(API), validation: validation([]), docs, files: [okFile], truncated: false });
    expect(matchBid({ ...bid, requirements: complete, requirementsStatus: "extracted" }, { ...profile, licenses: [{ code: "1468", name: "SW" }] }).verdict).toBe("go");
    const partial = mergeRequirements({ stored: toJson(API), validation: validation([]), docs, files: [okFile], truncated: true });
    expect(matchBid({ ...bid, requirements: partial, requirementsStatus: "extracted" }, { ...profile, licenses: [{ code: "1468", name: "SW" }] }).verdict).toBe("check");
  });
});

describe("sameRule / mergeKeywords", () => {
  it("compares license and region rules regardless of order", () => {
    expect(sameRule({ type: "license", anyOf: ["1", "2"] }, { type: "license", anyOf: ["2", "1"] })).toBe(true);
    expect(sameRule({ type: "region", allowed: "nationwide" }, { type: "region", allowed: ["서울"] })).toBe(false);
    expect(sameRule({ type: "region", allowed: ["경기", "서울"] }, { type: "region", allowed: ["서울", "경기"] })).toBe(true);
  });

  it("keeps title keywords first, de-duplicates and caps", () => {
    expect(mergeKeywords(["유지관리", "웹"], ["웹", "민원", "WEB"], 3)).toEqual(["유지관리", "웹", "민원"]);
  });
});
