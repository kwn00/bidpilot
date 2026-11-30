import { describe, expect, it } from "vitest";
import { createDemoSource } from "./demo";

const NOW = new Date("2026-12-01T01:00:00Z");
const source = createDemoSource(() => NOW);

describe("demo data source", () => {
  it("lists open demo notices, closing soonest first, trimmed like live rows", async () => {
    const { bids, truncated } = await source.listBids();
    expect(source.mode).toBe("demo");
    expect(bids).toHaveLength(18);
    expect(truncated).toBe(false);
    for (let i = 1; i < bids.length; i++) {
      expect(Date.parse(bids[i - 1].closeAt)).toBeLessThanOrEqual(Date.parse(bids[i].closeAt));
    }
    expect(bids.every((b) => b.source === "demo" && b.requirementsStatus === "extracted")).toBe(true);
    expect(bids.every((b) => b.summary === "" && b.scope.length === 0)).toBe(true);
    // The detail read stays complete.
    expect((await source.getBid("b01"))?.summary).not.toBe("");
  });

  it("rebuilds the set for a new day, so demo notices never go stale", async () => {
    const later = createDemoSource(() => new Date("2026-12-31T01:00:00Z"));
    const { bids } = await later.listBids();
    expect(bids).toHaveLength(18);
    expect(bids.every((b) => Date.parse(b.closeAt) > Date.parse("2026-12-31T01:00:00Z"))).toBe(true);
  });

  it("has open notices to show, by the same rule as the list", async () => {
    expect(await source.hasOpenBids()).toBe(true);
    // The set is rebuilt for each day, so a later day has open notices too.
    expect(await createDemoSource(() => new Date("2027-03-02T01:00:00Z")).hasOpenBids()).toBe(true);
  });

  it("finds a notice by id and returns null for unknown ids", async () => {
    expect((await source.getBid("b01"))?.title).toContain("가람시 통합민원시스템");
    expect(await source.getBid("nope")).toBeNull();
  });

  it("serves a visitor with the demo profile and watchlist", async () => {
    expect(await source.getViewer()).toEqual({ userId: null, email: null });
    const { profile, customized } = await source.getProfile();
    expect(customized).toBe(false);
    expect(profile.companyName).toBe("㈜솔마루소프트");
    expect(await source.getWatchlist()).toEqual(["b01", "b03"]);
    expect(await source.lastCollectedAt()).toBeNull();
  });

  it("resolves watched demo ids, keeping the order and marking unknown ones missing", async () => {
    const out = await source.getWatchedBids(["b03", "nope", "b01", "b03", "../x"]);
    expect(out.map((w) => [w.id, w.state])).toEqual([
      ["b03", "open"],
      ["nope", "missing"],
      ["b01", "open"],
    ]);
    expect(out[0]!.bid?.summary).toBe("");
  });

  it("links the converted pre-spec to its notice", async () => {
    const prespecs = await source.listPrespecs();
    const p01 = prespecs.find((p) => p.id === "p01");
    expect(p01?.linkedBidIds).toEqual(["b03"]);
    expect(prespecs.filter((p) => p.linkedBidIds.length === 0)).toHaveLength(3);
    expect((await source.getBid("b03"))?.prespecId).toBe("p01");
  });
});
