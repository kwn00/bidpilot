import { describe, expect, it } from "vitest";
import { getDemoData } from "../demo";
import { listBid } from "./open-bids";
import { packBids, unpackBids } from "./wire";

const NOW = new Date("2026-11-30T03:00:00Z");

describe("packBids / unpackBids", () => {
  const full = getDemoData(NOW).bids;

  it("rebuilds the same notices, full or trimmed for lists", () => {
    expect(unpackBids(packBids(full))).toEqual(full);
    const slim = full.map(listBid);
    expect(unpackBids(packBids(slim))).toEqual(slim);
  });

  it("survives the trip as JSON, as in the page payload", () => {
    const slim = full.map(listBid);
    expect(unpackBids(JSON.parse(JSON.stringify(packBids(slim))))).toEqual(slim);
  });

  it("sends a list notice in fewer bytes than the object form", () => {
    const slim = full.map(listBid);
    const before = JSON.stringify(slim).length;
    const after = JSON.stringify(packBids(slim)).length;
    expect(after).toBeLessThan(before * 0.85);
  });
});
