import { describe, expect, it } from "vitest";
import { KNOWN_DP_PRODUCTS, KNOWN_LICENSES } from "./catalog";

describe("profile choices", () => {
  it("offers the 업종 SW notices restrict to, once each, with 4-digit codes", () => {
    const codes = KNOWN_LICENSES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => /^\d{4}$/.test(c))).toBe(true);
    // E2E 2026-12: only 1468 and 0036 could be picked.
    expect(codes).toEqual(expect.arrayContaining(["1468", "0036", "1426", "1469", "1470", "6526", "1542", "6146"]));
  });

  it("offers the 직접생산 품명 SW notices ask for, once each, without spaces", () => {
    expect(new Set(KNOWN_DP_PRODUCTS).size).toBe(KNOWN_DP_PRODUCTS.length);
    expect(KNOWN_DP_PRODUCTS.every((p) => !/\s/.test(p))).toBe(true);
    // E2E 2026-12: 소프트웨어유지및지원서비스 (in about 130 notices) could not be picked.
    expect(KNOWN_DP_PRODUCTS).toEqual(
      expect.arrayContaining(["정보시스템유지관리서비스", "소프트웨어유지및지원서비스", "정보시스템개발서비스", "패키지소프트웨어개발및도입서비스"]),
    );
  });
});
