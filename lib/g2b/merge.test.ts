import { describe, expect, it } from "vitest";
import { toJson } from "../db/mappers";
import type { Requirement } from "../domain/types";
import { mergeBid, mergeLinks, type ExistingBid } from "./merge";
import { groupByNotice, noticeKey, normalizeBid, type NormalizedBid } from "./normalize";
import { ITEM_NEGOTIATION, ITEM_QUALIFICATION_CHANGED, LICENSE_ROWS, REGION_ROWS } from "./__fixtures__/g2b";
import type { G2bItem } from "./envelope";

const NOW = new Date("2026-11-30T05:35:00Z");
const STORED_AT = "2026-11-29T03:00:00+00:00";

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

const sizeReq: Requirement = {
  id: "size",
  title: "중소기업자간 경쟁",
  rule: { type: "companySize", allowed: ["micro", "small", "medium"] },
  source: { kind: "attachment", label: "입찰공고문 제3조", quote: "중소기업자만 참가" },
};
const extractedReqs: Requirement[] = [
  { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자/1468" } },
  sizeReq,
];

/** A stored row as the extraction job leaves it: this notice's API items plus what it read. */
function existingFrom(n: NormalizedBid, patch: Partial<ExistingBid> = {}): ExistingBid {
  return {
    id: n.row.id,
    bid_ord: n.row.bid_ord,
    changed_at: n.row.changed_at,
    requirements_status: "extracted",
    requirements: toJson([...n.requirements, sizeReq]),
    summary: "통합민원시스템 유지관리",
    scope: ["장애 대응", "기능 개선"],
    keywords: ["유지관리", "민원", "웹"],
    extraction_meta: { model: "claude-x", at: "2026-11-29T03:00:00Z" },
    base_price: null,
    tech_ratio: 90,
    price_ratio: 10,
    question_at: "2026-12-02T09:00:00.000Z",
    competition: null,
    attachments: toJson([
      { name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-1" },
      { name: "제안요청서.pdf", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-2" },
    ]),
    updated_at: STORED_AT,
    is_sw: true,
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
    expect(m.row.requirements).toEqual(toJson([...n.requirements, sizeReq]));
    expect(m.row.summary).toBe("통합민원시스템 유지관리");
    expect(m.row.scope).toEqual(["장애 대응", "기능 개선"]);
    expect(m.row.keywords).toEqual(["유지관리", "민원", "웹"]);
    expect(m.row.extraction_meta).toEqual({ model: "claude-x", at: "2026-11-29T03:00:00Z" });
    // Fresh API fields still update, but updated_at stays (nothing changed for the extraction job).
    expect(m.row.close_at).toBe(n.row.close_at);
    expect(m.row.updated_at).toBe(STORED_AT);
    // Never cleared: question_at (other jobs fill it) and the 배점.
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
    expect(m.row.updated_at).toBe(NOW.toISOString());
  });

  it("re-extracts when bid_ord differs", () => {
    const n = incoming(ITEM_NEGOTIATION);
    expect(mergeBid(existingFrom(n, { bid_ord: "001" }), n).decision).toBe("refresh");
  });

  it("refreshes pending / api_only rows; keeps failed and unsupported while unchanged", () => {
    const n = incoming(ITEM_NEGOTIATION);
    const apiOnly = toJson(n.requirements);
    for (const s of ["pending", "api_only"] as const) {
      const m = mergeBid(existingFrom(n, { requirements_status: s, requirements: apiOnly }), n);
      expect(m.decision).toBe("refresh");
      // Same notice, same API items: the extraction job's read stays valid.
      expect(m.row.updated_at).toBe(STORED_AT);
    }
    for (const s of ["failed", "unsupported"] as const) {
      const meta = { attempts: 2, last_error: "HTTP 503", at: "2026-11-29T03:00:00Z" };
      const m = mergeBid(existingFrom(n, { requirements_status: s, requirements: apiOnly, extraction_meta: meta }), n);
      expect(m.decision).toBe("preserve");
      expect(m.row.requirements_status).toBe(s);
      expect(m.row.extraction_meta).toEqual(meta);
      expect(m.row.updated_at).toBe(STORED_AT);
    }
  });

  it("retries a failed / unsupported notice that gained attachments, but keeps an extracted one", () => {
    const n = incoming(ITEM_NEGOTIATION);
    const before = toJson([{ name: "입찰공고문.zip", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=OLD" }]);
    for (const s of ["failed", "unsupported"] as const) {
      const m = mergeBid(existingFrom(n, { requirements_status: s, requirements: toJson(n.requirements), attachments: before }), n);
      expect(m.decision).toBe("refresh");
      expect(m.row.requirements_status).toBe("api_only");
      expect(m.row.updated_at).toBe(NOW.toISOString());
    }
    expect(mergeBid(existingFrom(n, { attachments: before }), n).decision).toBe("preserve");
    // No attachments before ("첨부 파일 정보가 아직 없음") counts as gaining them.
    expect(mergeBid(existingFrom(n, { requirements_status: "failed", requirements: toJson(n.requirements), attachments: [] }), n).decision).toBe("refresh");
  });

  it("re-extracts an extracted notice when this run's API items differ from the stored ones", () => {
    const n = incoming(ITEM_NEGOTIATION); // license 1468, region 경기
    const stored = [...extractedReqs.map((r) => (r.id === "license" ? { ...r, rule: { type: "license" as const, anyOf: ["1468", "0036"] } } : r)), ...n.requirements.filter((r) => r.id === "region")];
    const m = mergeBid(existingFrom(n, { requirements: toJson(stored) }), n);
    expect(m.decision).toBe("refresh");
    expect(m.row.requirements_status).toBe("api_only");
    expect((m.row.requirements as unknown as Requirement[]).map((r) => r.id)).toEqual(["license", "region"]);
    expect(m.row.updated_at).toBe(NOW.toISOString());
  });

  it("compares API items by rule, not by list order or quote, and only for types this run read", () => {
    const n = incoming(ITEM_QUALIFICATION_CHANGED); // license anyOf [1468, 0036]
    const reordered = n.requirements.map((r) =>
      r.rule.type === "license" ? { ...r, rule: { type: "license" as const, anyOf: [...r.rule.anyOf].reverse() }, source: { ...r.source, quote: "다른 문구" } } : r,
    );
    expect(reordered.find((r) => r.id === "license")?.rule).toEqual({ type: "license", anyOf: ["0036", "1468"] });
    expect(mergeBid(existingFrom(n, { requirements: toJson([...reordered, sizeReq]) }), n).decision).toBe("preserve");
    // Region not read this run: the stored region item (경기) is not compared.
    const partial = incoming(ITEM_NEGOTIATION, { license: true, region: false });
    const storedRegion: Requirement = { id: "region", title: "참가 가능 지역", rule: { type: "region", allowed: ["서울"] }, source: { kind: "api", label: "참가가능지역정보", quote: "서울" } };
    const stored = [...partial.requirements, storedRegion];
    expect(mergeBid(existingFrom(partial, { requirements: toJson(stored) }), partial).decision).toBe("preserve");
  });

  it("keeps is_sw for a stored notice while 면허제한 was not read", () => {
    const n = incoming({ ...ITEM_NEGOTIATION, bidNtceNm: "업무환경 개선 용역", infoBizYn: "N" }, { license: false, region: true });
    expect(n.row.is_sw).toBe(false);
    expect(mergeBid(existingFrom(n, { requirements_status: "api_only" }), n).row.is_sw).toBe(true);
    const read = incoming({ ...ITEM_NEGOTIATION, bidNtceNo: "R26BK90000909", bidNtceNm: "업무환경 개선 용역", infoBizYn: "N" });
    expect(mergeBid(existingFrom(read, { requirements_status: "api_only" }), read).row.is_sw).toBe(false);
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

  it("keeps a stored 참가가능지역 item over the list's 참가제한지역명 while this run did not look the region up", () => {
    const listOnly = { ...ITEM_NEGOTIATION, prtcptLmtRgnNm: "경기도" };
    const n = incoming(listOnly, { license: true, region: false });
    // The list fallback is in the incoming requirements, but the region does not count as read.
    expect(n.covered.region).toBe(false);
    expect(n.requirements.find((r) => r.id === "region")?.source.label).toBe("입찰공고 참가제한지역");
    const lookedUp: Requirement = { id: "region", title: "참가 가능 지역", rule: { type: "region", allowed: ["경기", "서울"] }, source: { kind: "api", label: "참가가능지역정보", quote: "경기도, 서울특별시 소재 업체" } };
    const stored = [...n.requirements.filter((r) => r.id !== "region"), lookedUp];

    // Extracted and otherwise unchanged: preserved (the list fallback is not a change).
    expect(mergeBid(existingFrom(n, { requirements: toJson([...stored, sizeReq]) }), n).decision).toBe("preserve");

    // Refreshed (api_only): the stored lookup item stays, not the list one.
    const m = mergeBid(existingFrom(n, { requirements_status: "api_only", requirements: toJson(stored) }), n);
    expect(m.decision).toBe("refresh");
    expect((m.row.requirements as unknown as Requirement[]).find((r) => r.id === "region")).toEqual(lookedUp);

    // A stored list-derived item gives way to the current list.
    const oldList: Requirement = { ...lookedUp, rule: { type: "region", allowed: ["서울"] }, source: { kind: "api", label: "입찰공고 참가제한지역", quote: "서울특별시 소재 업체" } };
    const r = mergeBid(existingFrom(n, { requirements_status: "api_only", requirements: toJson([oldList]) }), n);
    expect((r.row.requirements as unknown as Requirement[]).find((x) => x.id === "region")?.rule).toEqual({ type: "region", allowed: ["경기"] });
  });

  it("keeps the stored lookup rows in raw for the types this run did not look up", () => {
    const stored = { license_rows: toJson([{ lcnsLmtNm: "소프트웨어사업자/1468" }]), region_rows: toJson([{ prtcptPsblRgnNm: "서울특별시" }]) };
    const none = incoming(ITEM_NEGOTIATION, { license: false, region: false });
    for (const status of ["extracted", "api_only"] as const) {
      const m = mergeBid(existingFrom(none, { requirements_status: status, ...stored }), none);
      expect(m.row.raw).toMatchObject({ licenseLimit: stored.license_rows, region: stored.region_rows });
    }
    // Never looked up: stays null.
    expect(mergeBid(existingFrom(none), none).row.raw).toMatchObject({ licenseLimit: null, region: null });
    // Looked up this run: this run's rows replace the stored ones.
    const read = incoming(ITEM_NEGOTIATION);
    const m = mergeBid(existingFrom(read, stored), read);
    expect(m.row.raw).toMatchObject({ licenseLimit: [LICENSE_ROWS[0]], region: [REGION_ROWS[0]] });
  });

  it("takes the 배점 from this run's list item, and keeps the stored pair when the item has none", () => {
    // The notice's 배점 changed (80 : 20 in the list, 90 : 10 stored): the list wins, on both paths.
    const changed = incoming({ ...ITEM_NEGOTIATION, techAbltEvlRt: "80", bidPrceEvlRt: "20" });
    for (const status of ["extracted", "api_only"] as const) {
      const m = mergeBid(existingFrom(changed, { requirements_status: status, requirements: toJson(changed.requirements) }), changed);
      expect(m.decision).toBe(status === "extracted" ? "preserve" : "refresh");
      expect(m.row).toMatchObject({ tech_ratio: 80, price_ratio: 20 });
      // A 배점 change alone does not void the extraction job's read.
      expect(m.row.updated_at).toBe(STORED_AT);
    }
    // Stored before the collector read the 배점: filled now.
    const fresh = incoming(ITEM_NEGOTIATION);
    expect(mergeBid(existingFrom(fresh, { tech_ratio: null, price_ratio: null }), fresh).row).toMatchObject({ tech_ratio: 90, price_ratio: 10 });
    // No 배점 in this run's item ("" or malformed): the stored pair stays.
    for (const item of [{ ...ITEM_NEGOTIATION, techAbltEvlRt: "", bidPrceEvlRt: "" }, { ...ITEM_NEGOTIATION, techAbltEvlRt: "90", bidPrceEvlRt: "" }]) {
      const none = incoming(item);
      expect(none.row.tech_ratio).toBeNull();
      expect(mergeBid(existingFrom(none, { tech_ratio: 70, price_ratio: 30 }), none).row).toMatchObject({ tech_ratio: 70, price_ratio: 30 });
      expect(mergeBid(existingFrom(none, { tech_ratio: null, price_ratio: null }), none).row).toMatchObject({ tech_ratio: null, price_ratio: null });
    }
    // A new notice is inserted with its 배점.
    expect(mergeBid(null, fresh).row).toMatchObject({ tech_ratio: 90, price_ratio: 10 });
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
