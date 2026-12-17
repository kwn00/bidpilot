import { describe, expect, it } from "vitest";
import { basePriceFor } from "./base-price";

describe("basePriceFor", () => {
  const no = "R26BK00000001";
  it("takes the amount of the same 차수", () => {
    const rows = [
      { bidNtceNo: no, bidNtceOrd: "000", bssamt: "70000000" },
      { bidNtceNo: no, bidNtceOrd: "001", bssamt: "71,500,000" },
    ];
    expect(basePriceFor(rows, no, "001")).toBe(71_500_000);
  });

  it("takes the one amount every row agrees on when the 차수 has no row", () => {
    const rows = [
      { bidNtceNo: no, bidNtceOrd: "000", bssamt: "70000000" },
      { bidNtceNo: no, bidNtceOrd: "001", bssamt: "70000000" },
    ];
    expect(basePriceFor(rows, no, "002")).toBe(70_000_000);
  });

  it("is null when rows disagree, are empty, or belong to another 공고번호", () => {
    expect(
      basePriceFor(
        [
          { bidNtceNo: no, bidNtceOrd: "000", bssamt: "70000000" },
          { bidNtceNo: no, bidNtceOrd: "001", bssamt: "71000000" },
        ],
        no,
        "002",
      ),
    ).toBeNull();
    expect(basePriceFor([{ bidNtceNo: no, bidNtceOrd: "000", bssamt: "" }], no, "000")).toBeNull();
    expect(basePriceFor([{ bidNtceNo: "R26BK99999999", bidNtceOrd: "000", bssamt: "70000000" }], no, "000")).toBeNull();
    expect(basePriceFor([], no, "000")).toBeNull();
  });
});
