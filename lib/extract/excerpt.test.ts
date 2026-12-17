import { describe, expect, it } from "vitest";
import { allocateChars, excerpt, OMISSION_MARK } from "./excerpt";

const filler = (n: number, tag = "과업") => Array.from({ length: n }, (_, i) => `${tag} 설명 ${i + 1}: 정기 점검과 장애 대응 절차를 수행한다.`).join("\n");

describe("allocateChars", () => {
  it("sends everything when it fits", () => {
    expect(allocateChars([100, 200], 1_000)).toEqual([100, 200]);
  });

  it("sends short documents whole and shares the rest among long ones", () => {
    const [a, b, c] = allocateChars([5_000, 100_000, 100_000], 45_000);
    expect(a).toBe(5_000);
    expect(b).toBe(20_000);
    expect(c).toBe(20_000);
  });

  it("gives the first document a double share", () => {
    const [a, b] = allocateChars([100_000, 100_000], 30_000);
    expect(a).toBe(20_000);
    expect(b).toBe(10_000);
  });

  it("never goes over the budget", () => {
    const shares = allocateChars([70_000, 3_000, 90_000, 40_000], 72_000);
    expect(shares.reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(72_000);
    expect(shares[1]).toBe(3_000);
  });
});

describe("excerpt", () => {
  it("returns short text unchanged", () => {
    expect(excerpt("짧은 문서", 100)).toEqual({ text: "짧은 문서", cut: false, missed: false });
  });

  it("keeps the start and the eligibility passage deep inside a long document", () => {
    const clause = "제5조(입찰참가자격)\n1. 소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자\n2. 중소기업자간 경쟁제품으로 중소기업자만 참가 가능";
    const text = `사업명: 통합민원시스템 유지관리\n${filler(600)}\n${clause}\n${filler(600, "기타")}`;
    const out = excerpt(text, 10_000);
    expect(out.cut).toBe(true);
    expect(out.missed).toBe(false);
    expect(out.text.startsWith("사업명: 통합민원시스템 유지관리")).toBe(true);
    expect(out.text).toContain("업종코드 1468)로 등록한 자");
    expect(out.text).toContain("중소기업자만 참가 가능");
    expect(out.text).toContain(OMISSION_MARK);
    expect(out.text.length).toBeLessThan(10_500);
  });

  it("reports a missed passage when keyword passages do not fit", () => {
    const parts = Array.from({ length: 40 }, (_, i) => `${filler(60)}\n${i + 1}. 최근 3년 이내 유지관리 실적이 있는 자`);
    const out = excerpt(parts.join("\n"), 5_000);
    expect(out.cut).toBe(true);
    expect(out.missed).toBe(true);
    expect(out.text.length).toBeLessThan(5_600);
  });

  it("is not missed when only text without keywords is left out", () => {
    const text = `제3조(입찰참가자격) 중소기업자만 참가 가능\n${filler(500)}`;
    const out = excerpt(text, 3_000);
    expect(out).toMatchObject({ cut: true, missed: false });
    expect(out.text).toContain("중소기업자만 참가 가능");
  });

  it("starts and ends kept passages on whole lines", () => {
    const text = `${filler(300)}\n공동수급 불가: 단독으로만 참여할 수 있음\n${filler(300)}`;
    const out = excerpt(text, 4_000);
    for (const line of out.text.split("\n")) {
      if (line === OMISSION_MARK) continue;
      expect(line === "공동수급 불가: 단독으로만 참여할 수 있음" || /^과업 설명 \d+: 정기 점검과 장애 대응 절차를 수행한다\.$/.test(line)).toBe(true);
    }
  });
});
