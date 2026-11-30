import { describe, expect, it } from "vitest";
import { getDemoData } from "../demo";
import { hasDemoBidIdShape, isBidId } from "./ids";

describe("isBidId", () => {
  it("accepts collected and demo ids", () => {
    expect(isBidId("R26BK01234567-000")).toBe(true);
    expect(isBidId("20261130123-00")).toBe(true);
    expect(isBidId("b01")).toBe(true);
  });

  it("rejects anything a URL segment or a query could trip on", () => {
    for (const bad of ["", "-000", "a/b", "a b", "a%2Fb", "가람-000", "x".repeat(101), null, 7]) {
      expect(isBidId(bad)).toBe(false);
    }
  });
});

describe("hasDemoBidIdShape", () => {
  it("matches every demo notice id and no collected id", () => {
    for (const b of getDemoData(new Date("2026-12-01T01:00:00Z")).bids) expect(hasDemoBidIdShape(b.id)).toBe(true);
    for (const live of ["R26BK01234567-000", "20261130123-00", "b01-000", "B01", "b", "bb01", ""]) {
      expect(hasDemoBidIdShape(live)).toBe(false);
    }
  });
});
