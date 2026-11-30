import { describe, expect, it } from "vitest";
import { toJson } from "../db/mappers";
import type { Requirement } from "../domain/types";
import { mergeBid, mergeLinks, type ExistingBid } from "./merge";
import { groupByNotice, noticeKey, normalizeBid, type NormalizedBid } from "./normalize";
import { ITEM_NEGOTIATION, ITEM_QUALIFICATION_CHANGED, LICENSE_ROWS, REGION_ROWS } from "./__fixtures__/g2b";
import type { G2bItem } from "./envelope";

const NOW = new Date("2026-11-30T05:35:00Z");

function incoming(item: G2bItem, covered = { license: true, region: true }): NormalizedBid {
  const k = noticeKey(item)!;
  const n = normalizeBid(
    item,
    {
      licenseRows: groupByNotice(LICENSE_ROWS).get(k),
      licenseCovered: covered.license,
      regionRows: groupByNotice(REGION_ROWS).get(k),
      regionCovered: covered.region,
    },
    NOW,
  );
  if (!n) throw new Error("fixture did not normalize");
  return n;
}

const extractedReqs: Requirement[] = [
  { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자/1468" } },
  { id: "size", title: "중소기업자간 경쟁", rule: { type: "companySize", allowed: ["micro", "small", "medium"] }, source: { kind: "attachment", label: "입찰공고문 제3조", quote: "중소기업자만 참가" } },
];

function existingFrom(n: NormalizedBid, patch: Partial<ExistingBid> = {}): ExistingBid {
  return {
    id: n.row.id,
    bid_ord: n.row.bid_ord,
    changed_at: n.row.changed_at,
    requirements_status: "extracted",
    requirements: toJson(extractedReqs),
    summary: "통합민원시스템 유지관리",
    scope: ["장애 대응", "기능 개선"],
    keywords: ["유지관리", "민원", "웹"],
    extraction_meta: { model: "claude-x", at: "2026-11-29T03:00:00Z" },
    base_price: null,
    tech_ratio: 90,
    price_ratio: 10,
    question_at: "2026-12-02T09:00:00.000Z",
    competition: null,
    attachments: toJson([{ name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-1" }]),
    ...patch,
  };
}

describe("mergeBid (the upsert-preserve rule)", () => {
  it("inserts a new notice as collected", () => {
    const n = incoming(ITEM_NEGOTIATION);
    const m = mergeBid(null, n);
    expect(m.decision).toBe("insert");
    expect(m.row).toBe(n.row);
  });

  it("keeps extraction when 차수 and changed_at are unchanged", () => {
    const n = incoming(ITEM_NEGOTIATION);
    const m = mergeBid(existingFrom(n), n);
    expect(m.decision).toBe("preserve");
    expect(m.row.requirements_status).toBe("extracted");
    expect(m.row.requirements).toEqual(toJson(extractedReqs));
    expect(m.row.summary).toBe("통합민원시스템 유지관리");
    expect(m.row.scope).toEqual(["장애 대응", "기능 개선"]);
    expect(m.row.keywords).toEqual(["유지관리", "민원", "웹"]);
    expect(m.row.extraction_meta).toEqual({ model: "claude-x", at: "2026-11-29T03:00:00Z" });
    // Fresh API fields still update.
    expect(m.row.close_at).toBe(n.row.close_at);
    expect(m.row.updated_at).toBe(NOW.toISOString());
    // Columns other jobs fill are never cleared.
    expect(m.row.tech_ratio).toBe(90);
    expect(m.row.question_at).toBe("2026-12-02T09:00:00.000Z");
  });

  it("treats equal instants in different ISO spellings as unchanged", () => {
    const n = incoming(ITEM_QUALIFICATION_CHANGED);
    const m = mergeBid(existingFrom(n, { changed_at: "2026-11-29T07:40:12+00:00" }), n);
    expect(m.decision).toBe("preserve");
  });

  it("re-extracts when changed_at moved: API requirements, status api_only, previous summary kept on screen", () => {
    const n = incoming(ITEM_QUALIFICATION_CHANGED);
    const m = mergeBid(existingFrom(n, { changed_at: "2026-11-28T06:00:00.000Z" }), n);
    expect(m.decision).toBe("refresh");
    expect(m.row.requirements_status).toBe("api_only");
    const ids = (m.row.requirements as unknown as Requirement[]).map((r) => r.id);
    expect(ids).toEqual(["license", "region"]);
    expect(m.row.summary).toBe("통합민원시스템 유지관리");
    expect(m.row.extraction_meta).toEqual({ model: "claude-x", at: "2026-11-29T03:00:00Z" });
    expect(m.row.keywords).toEqual(expect.arrayContaining(["홈페이지", "운영", "유지보수", "민원"]));
  });

  it("re-extracts when bid_ord differs", () => {
    const n = incoming(ITEM_NEGOTIATION);
    expect(mergeBid(existingFrom(n, { bid_ord: "001" }), n).decision).toBe("refresh");
  });

  it("refreshes pending / api_only / failed rows even when unchanged; keeps unsupported", () => {
    const n = incoming(ITEM_NEGOTIATION);
    for (const s of ["pending", "api_only", "failed"] as const) {
      expect(mergeBid(existingFrom(n, { requirements_status: s }), n).decision).toBe("refresh");
    }
    expect(mergeBid(existingFrom(n, { requirements_status: "unsupported" }), n).decision).toBe("preserve");
  });

  it("carries over the stored API item of a type this run could not read", () => {
    const n = incoming(ITEM_NEGOTIATION, { license: false, region: true });
    const stored: Requirement[] = [
      { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "1468" } },
      { id: "region", title: "참가 가능 지역", rule: { type: "region", allowed: ["서울"] }, source: { kind: "api", label: "참가가능지역정보", quote: "서울특별시 소재 업체" } },
    ];
    const m = mergeBid(existingFrom(n, { requirements_status: "api_only", requirements: toJson(stored) }), n);
    const out = m.row.requirements as unknown as Requirement[];
    // region from this run (경기), license carried over from the stored row
    expect(out.map((r) => [r.id, r.rule])).toEqual([
      ["region", { type: "region", allowed: ["경기"] }],
      ["license", { type: "license", anyOf: ["1468"] }],
    ]);
  });

  it("does not clear stored attachments when this run found none", () => {
    const n = incoming({ ...ITEM_NEGOTIATION, ntceSpecDocUrl1: "", ntceSpecDocUrl2: "" });
    expect(n.row.attachments).toEqual([]);
    const m = mergeBid(existingFrom(n, { requirements_status: "api_only" }), n);
    expect(m.row.attachments).toEqual(existingFrom(n).attachments);
  });
});

describe("mergeLinks", () => {
  it("unions without duplicates, existing order first", () => {
    expect(mergeLinks(["a", "b"], ["b", "c", ""])).toEqual(["a", "b", "c"]);
    expect(mergeLinks(null, ["x"])).toEqual(["x"]);
  });
});
