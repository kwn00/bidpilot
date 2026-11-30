import { describe, expect, it } from "vitest";
import type { Bid } from "../domain/types";
import { openBids } from "./open-bids";
import { LIST_LIMIT } from "./source";

const NOW = new Date("2026-11-30T03:00:00Z");

function bid(no: string, ord: string, over: Partial<Bid> = {}): Bid {
  return {
    id: `${no}-${ord}`,
    source: "live",
    no,
    ord,
    title: `${no} ${ord}`,
    agency: "기관",
    localGov: false,
    workType: "일반용역",
    method: "other",
    estPrice: null,
    postedAt: "2026-11-28T00:00:00Z",
    closeAt: "2026-12-05T01:00:00Z",
    openAt: "2026-12-05T02:00:00Z",
    attachments: [],
    keywords: [],
    summary: "",
    scope: [],
    requirements: [],
    requirementsStatus: "api_only",
    competition: {},
    ...over,
  };
}

describe("openBids", () => {
  it("keeps only the latest 차수 of each 공고번호", () => {
    const list = openBids([bid("A", "000"), bid("A", "002"), bid("A", "001"), bid("B", "000")], NOW);
    expect(list.map((b) => b.id).sort()).toEqual(["A-002", "B-000"]);
  });

  it("hides a notice whose latest 차수 is a cancellation", () => {
    const list = openBids([bid("A", "000"), bid("A", "001", { cancelled: true })], NOW);
    expect(list).toEqual([]);
  });

  it("keeps notices closed less than a day ago and drops older ones", () => {
    const list = openBids(
      [
        bid("A", "000", { closeAt: "2026-11-29T04:00:00Z" }), // 23h ago
        bid("B", "000", { closeAt: "2026-11-29T02:00:00Z" }), // 25h ago
      ],
      NOW,
    );
    expect(list.map((b) => b.no)).toEqual(["A"]);
  });

  it("sorts newest posted first, then by id, and caps the list", () => {
    const list = openBids(
      [
        bid("A", "000", { postedAt: "2026-11-27T00:00:00Z" }),
        bid("C", "000", { postedAt: "2026-11-29T00:00:00Z" }),
        bid("B", "000", { postedAt: "2026-11-29T00:00:00Z" }),
      ],
      NOW,
    );
    expect(list.map((b) => b.no)).toEqual(["B", "C", "A"]);

    const many = Array.from({ length: LIST_LIMIT + 50 }, (_, i) => bid(`N${i}`, "000"));
    expect(openBids(many, NOW)).toHaveLength(LIST_LIMIT);
  });
});
