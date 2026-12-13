import { describe, expect, it } from "vitest";
import { KNOWN_DP_PRODUCTS } from "./catalog";
import { canonicalProduct, checkDirectProduction, parseProducts } from "./products";
import type { DirectProduction } from "./types";

const MAINT = "정보시스템유지관리서비스";
const SWSUP = "소프트웨어유지및지원서비스";
const DEV = "정보시스템개발서비스";
const PKG = "패키지소프트웨어개발및도입서비스";
const INFRA = "정보인프라구축서비스";

const CTX = { today: "2026-12-12", due: "2026-12-20" };
const valid = (product: string): DirectProduction => ({ product, validUntil: "2027-06-30" });

describe("canonicalProduct", () => {
  it("drops spaces and 세부품명번호", () => {
    expect(canonicalProduct("정보시스템개발서비스(8111159901)")).toBe(DEV);
    expect(canonicalProduct("패키지소프트웨어개발및도입서비스(세부품명번호:8111159801)")).toBe(PKG);
    expect(canonicalProduct("소프트웨어 유지 및 지원서비스")).toBe(SWSUP);
  });

  it("reads a known 품명 written short or with 용역", () => {
    expect(canonicalProduct("정보시스템유지관리")).toBe(MAINT);
    expect(canonicalProduct("소프트웨어유지및지원")).toBe(SWSUP);
    expect(canonicalProduct("정보시스템유지관리용역서비스")).toBe(MAINT);
    expect(canonicalProduct("소프트웨어엔지니어링업(정보시스템개발서비스)")).toBe(DEV);
  });

  it("keeps other 품명 as written", () => {
    expect(canonicalProduct("영상감시장치")).toBe("영상감시장치");
    expect(canonicalProduct("정보시스템유지및지원서비스")).toBe("정보시스템유지및지원서비스");
  });

  it("knows every 품명 the profile form offers", () => {
    for (const p of KNOWN_DP_PRODUCTS) expect(canonicalProduct(p)).toBe(p);
  });
});

describe("parseProducts", () => {
  it.each([
    [MAINT, "one", [MAINT]],
    ["정보시스템유지관리서비스또는소프트웨어유지및지원서비스", "any", [MAINT, SWSUP]],
    [
      "정보시스템유지관리서비스(세부품명번호:8111189901)또는소프트웨어유지및지원서비스(세부품명번호:8111229901)",
      "any",
      [MAINT, SWSUP],
    ],
    ["정보시스템유지관리서비스또는소프트웨어유지및지원서비스또는인터넷지원개발서비스", "any", [MAINT, SWSUP, "인터넷지원개발서비스"]],
    ["정보시스템유지관리또는소프트웨어유지및지원서비스", "any", [MAINT, SWSUP]],
    ["정보시스템개발서비스,소프트웨어유지및지원서비스,정보시스템유지관리서비스중하나이상", "any", [DEV, SWSUP, MAINT]],
    [
      "운영위탁서비스(8111181101),정보시스템유지관리서비스(811189901),정보시스템개발서비스(8111159901)중하나",
      "any",
      ["운영위탁서비스", MAINT, DEV],
    ],
    ["정보시스템개발서비스,정보인프라구축서비스(동시충족)", "all", [DEV, INFRA]],
    ["정보시스템유지관리서비스및소프트웨어유지및지원서비스", "both", [MAINT, SWSUP]],
    ["정보시스템개발서비스와패키지소프트웨어개발및도입서비스", "both", [DEV, PKG]],
    ["정보시스템유지관리서비스(8111189901),소프트웨어유지및지원서비스(8111229901),정보인프라구축서비스(8111179901)", "list", [MAINT, SWSUP, INFRA]],
    ["동보장치,마을무선방송장치", "list", ["동보장치", "마을무선방송장치"]],
    ["차량번호판독기(주차단속및보안용제품에한함)또는무인교통감시장치", "any", ["차량번호판독기(주차단속및보안용제품에한함)", "무인교통감시장치"]],
  ])("%s → %s", (text, mode, names) => {
    expect(parseProducts(text)).toEqual({ mode, names });
  });

  it("keeps a 및 inside a known 품명", () => {
    expect(parseProducts(SWSUP)).toEqual({ mode: "one", names: [SWSUP] });
    expect(parseProducts(PKG)).toEqual({ mode: "one", names: [PKG] });
  });
});

describe("checkDirectProduction", () => {
  it("passes a company holding one of the 품명 joined by 또는", () => {
    const r = checkDirectProduction("정보시스템유지관리서비스또는소프트웨어유지및지원서비스", [valid(SWSUP)], CTX);
    expect(r.status).toBe("pass");
    expect(r.note).toBe(`직접생산확인(${SWSUP}) 유효(~2027.06.30)`);
  });

  it("passes a 품명 written with its 세부품명번호 or short", () => {
    expect(checkDirectProduction("정보시스템개발서비스(8111159901)", [valid(DEV)], CTX)).toEqual({
      status: "pass",
      note: "직접생산확인 유효(~2027.06.30)",
    });
    expect(checkDirectProduction("정보시스템유지관리", [valid(MAINT)], CTX).status).toBe("pass");
  });

  it("matches a profile 품명 written with spaces", () => {
    expect(checkDirectProduction(SWSUP, [valid("소프트웨어 유지 및 지원서비스")], CTX).status).toBe("pass");
  });

  it("fails a company holding none of the 품명", () => {
    expect(checkDirectProduction("정보시스템유지관리서비스또는소프트웨어유지및지원서비스", [valid(DEV)], CTX)).toEqual({
      status: "fail",
      note: `직접생산확인 증명서(${MAINT} 또는 ${SWSUP}) 없음`,
    });
    expect(checkDirectProduction(MAINT, [], CTX)).toEqual({ status: "fail", note: `직접생산확인 증명서(${MAINT}) 없음` });
  });

  it("takes the best certificate among the alternatives", () => {
    const expired = { product: MAINT, validUntil: "2026-11-30" };
    const r = checkDirectProduction("정보시스템유지관리서비스또는소프트웨어유지및지원서비스", [expired, valid(SWSUP)], CTX);
    expect(r.status).toBe("pass");
    const only = checkDirectProduction("정보시스템유지관리서비스또는소프트웨어유지및지원서비스", [expired], CTX);
    expect(only).toEqual({ status: "fail", note: `직접생산확인(${MAINT}) 유효기간 만료(2026.11.30)` });
  });

  it("needs every 품명 when the notice says 동시충족", () => {
    const text = "정보시스템개발서비스,정보인프라구축서비스(동시충족)";
    expect(checkDirectProduction(text, [valid(DEV), valid(INFRA)], CTX).status).toBe("pass");
    expect(checkDirectProduction(text, [valid(DEV)], CTX)).toEqual({
      status: "fail",
      note: `직접생산확인 증명서(${INFRA}) 없음. ${DEV}, ${INFRA} 모두 필요`,
    });
  });

  it("leaves 및 and a bare list to 확인 when the company holds some of them", () => {
    const both = checkDirectProduction("정보시스템유지관리서비스및소프트웨어유지및지원서비스", [valid(MAINT)], CTX);
    expect(both).toEqual({ status: "unknown", note: `나열된 품명(${MAINT}, ${SWSUP}) 중 ${SWSUP} 없음. 모두 필요한지 공고문에서 확인` });
    const list = checkDirectProduction("정보시스템유지관리서비스,소프트웨어유지및지원서비스", [valid(SWSUP)], CTX);
    expect(list.status).toBe("unknown");
    expect(list.note).toContain("하나만 있어도 되는지");
    expect(checkDirectProduction("정보시스템유지관리서비스,소프트웨어유지및지원서비스", [valid(MAINT), valid(SWSUP)], CTX).status).toBe("pass");
    expect(checkDirectProduction("정보시스템유지관리서비스,소프트웨어유지및지원서비스", [valid(DEV)], CTX).status).toBe("fail");
  });

  it("keeps the deadline check for the certificate used", () => {
    const r = checkDirectProduction("정보시스템유지관리서비스또는소프트웨어유지및지원서비스", [{ product: SWSUP, validUntil: "2026-12-15" }], CTX);
    expect(r).toEqual({
      status: "unknown",
      note: `직접생산확인(${SWSUP}): 입찰 마감(2026.12.20) 전에 유효기간 만료(2026.12.15). 갱신 여부 확인`,
    });
  });
});
