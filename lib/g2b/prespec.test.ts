import { describe, expect, it } from "vitest";
import { prespecFromRow } from "../db/mappers";
import { normalizePrespec } from "./prespec";
import { PRESPEC_ITEMS } from "./__fixtures__/g2b";

describe("normalizePrespec", () => {
  it("maps an SW 사전규격 to a row", () => {
    const p = normalizePrespec(PRESPEC_ITEMS[0]);
    expect(p).not.toBeNull();
    expect(p!.isSw).toBe(true);
    expect(p!.bidNos).toEqual(["R26BK90000101"]);
    expect(p!.row).toMatchObject({
      id: "R26BD90000011",
      title: "2027년 통합민원시스템 유지관리 용역",
      agency: "경기도 수원시",
      est_price: 200000000,
      posted_at: "2026-11-20T04:00:00.000Z",
      opinion_close_at: "2026-11-27T09:00:00.000Z",
      is_sw: true,
      linked_bid_ids: [],
    });
    expect(p!.row.spec_urls).toEqual([{ name: "규격서 1", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-P1" }]);
    const domain = prespecFromRow({ ...p!.row, collected_at: "2026-11-30T05:00:00.000Z" });
    expect(domain.specUrls).toHaveLength(1);
    expect(domain.keywords).toEqual(expect.arrayContaining(["유지관리", "민원"]));
  });

  it("marks a non-SW 사전규격 so the collector drops it", () => {
    expect(normalizePrespec(PRESPEC_ITEMS[1])!.isSw).toBe(false);
  });

  it("returns null without a 등록번호 or title", () => {
    expect(normalizePrespec({ prdctClsfcNoNm: "x" })).toBeNull();
    expect(normalizePrespec({ bfSpecRgstNo: "R1" })).toBeNull();
  });
});
