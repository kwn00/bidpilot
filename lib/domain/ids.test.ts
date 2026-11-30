import { describe, expect, it } from "vitest";
import { isBidId } from "./ids";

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
