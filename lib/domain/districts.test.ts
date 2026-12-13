import { describe, expect, it } from "vitest";
import { DISTRICTS, FORMER_GWANGJU, cleanDistrict, hasDistricts, isDistrictOf, regionsWithDistrict } from "./districts";
import { REGIONS } from "./match";

describe("DISTRICTS", () => {
  it("covers exactly the 시·도 in REGIONS", () => {
    expect(Object.keys(DISTRICTS).sort()).toEqual([...REGIONS].sort());
  });

  it("has the official count of 시·군·구 for each 시·도", () => {
    const count = Object.fromEntries(Object.entries(DISTRICTS).map(([r, ds]) => [r, ds.length]));
    expect(count).toEqual({
      서울: 25, 부산: 16, 대구: 9, 인천: 11, 대전: 5, 울산: 5, 세종: 0, 경기: 31, 강원: 18,
      충북: 11, 충남: 15, 전북: 14, 전남광주: 27, 경북: 22, 경남: 18, 제주: 2,
    });
  });

  it("lists no name twice inside one 시·도", () => {
    for (const ds of Object.values(DISTRICTS)) expect(new Set(ds).size).toBe(ds.length);
  });

  it("puts the former 광주광역시 구 inside 전남광주", () => {
    for (const d of FORMER_GWANGJU) expect(isDistrictOf("전남광주", d)).toBe(true);
  });
});

describe("district helpers", () => {
  it("finds every 시·도 with a given name", () => {
    expect(regionsWithDistrict("고성군").sort()).toEqual(["강원", "경남"]);
    expect(regionsWithDistrict("부천시")).toEqual(["경기"]);
    expect(regionsWithDistrict("군위군")).toEqual(["대구"]);
    expect(regionsWithDistrict("가람시")).toEqual([]);
  });

  it("keeps a 시·군·구 only when it lies in the 시·도", () => {
    expect(cleanDistrict("경기", " 부천시 ")).toBe("부천시");
    expect(cleanDistrict("서울", "부천시")).toBe("");
    expect(cleanDistrict("", "부천시")).toBe("");
    expect(cleanDistrict("경기", undefined)).toBe("");
    expect(cleanDistrict("경기", 3)).toBe("");
  });

  it("세종 has no 시·군·구", () => {
    expect(hasDistricts("세종")).toBe(false);
    expect(hasDistricts("경기")).toBe(true);
    expect(hasDistricts("")).toBe(false);
  });
});
