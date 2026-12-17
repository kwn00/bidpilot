import { describe, expect, it } from "vitest";
import type { WorkRecord } from "./types";
import { allowsSum, checkRecords, requiredCount } from "./records";

const NB = "\u00a0";
const YEAR = 2026;
const rec = (title: string, amount: number, year: number, keywords: string[]): WorkRecord => ({
  id: title,
  title,
  agency: "기관",
  amount,
  year,
  keywords,
});

const portal = rec("누리보건연구원 연구데이터 포털 구축", 310_000_000, 2025, ["데이터", "포털", "구축"]);
const homepage = rec("다온정보진흥원 홈페이지 운영 및 유지보수", 92_000_000, 2025, ["홈페이지", "웹"]);
const civil = rec("가람시 통합민원시스템 유지관리", 180_000_000, 2025, ["유지관리", "민원"]);

describe("requiredCount", () => {
  it("reads N건 이상, else 1", () => {
    expect(requiredCount("단일건수 3건 이상 유사 실적이 있는 업체")).toBe(3);
    expect(requiredCount("1.95억 4 건 이상 준공 실적")).toBe(4);
    expect(requiredCount("1건 이상 보유한 업체")).toBe(1);
    expect(requiredCount("단일 계약 2억원 이상")).toBe(1);
  });
});

describe("allowsSum", () => {
  it("합산 counts unless the quote rules it out", () => {
    expect(allowsSum("최근 3년간 개발 및 유지관리 사업이행 실적(합산 금액 기준)")).toBe(true);
    expect(allowsSum("실적 합산 불인정")).toBe(false);
    expect(allowsSum("복수 실적의 합산은 인정하지 않음")).toBe(false);
    expect(allowsSum("단일 계약 2억원 이상")).toBe(false);
  });
});

describe("checkRecords", () => {
  it("a record sharing only the kind of work (구축) is not similar → 확인필요", () => {
    const c = checkRecords(
      { keywords: ["재해복구", "구축"], minAmount: 500_000_000, withinYears: 5 },
      "재해복구시스템(사업비 5억원 이상) 구축 실적",
      [portal],
      YEAR,
    );
    expect(c).toEqual({
      status: "unknown",
      note: "'누리보건연구원 연구데이터 포털 구축' 실적은 분야(재해복구)가 달라 유사 실적으로 인정되는지 공고문에서 확인",
    });
  });

  it("a record in the field but of another kind of work stays 확인필요", () => {
    const c = checkRecords({ keywords: ["데이터", "유지관리"], minAmount: 0, withinYears: 3 }, "데이터 시스템 유지관리 실적", [portal], YEAR);
    expect(c.note).toBe(
      "'누리보건연구원 연구데이터 포털 구축' 실적은 사업 유형(유지관리)이 달라 유사 실적으로 인정되는지 공고문에서 확인",
    );
  });

  it("field and kind of work both match → pass", () => {
    const c = checkRecords({ keywords: ["데이터", "구축"], minAmount: 300_000_000, withinYears: 3 }, "데이터 플랫폼 구축", [portal], YEAR);
    expect(c).toEqual({ status: "pass", note: `'누리보건연구원 연구데이터 포털 구축'(3억${NB}1,000만원) 실적이 기준(3억원) 이상` });
  });

  it("유지보수 and 유지관리 are the same, and the title counts as well as the keywords", () => {
    const c = checkRecords({ keywords: ["홈페이지", "유지보수"], minAmount: 50_000_000, withinYears: 3 }, "홈페이지 유지보수 실적", [homepage], YEAR);
    expect(c.status).toBe("pass");
    const civilOnly = checkRecords({ keywords: ["유지보수"], minAmount: 100_000_000, withinYears: 3 }, "정보시스템 유지보수 실적", [civil], YEAR);
    expect(civilOnly.status).toBe("pass");
  });

  it("N건 이상 needs that many qualifying records", () => {
    const rule = { keywords: ["유지관리"], minAmount: 50_000_000, withinYears: 3 };
    const quote = "최근 3년간 정보시스템 유지관리 실적 2건 이상";
    expect(checkRecords(rule, quote, [civil], YEAR)).toEqual({
      status: "unknown",
      note: "기준에 맞는 실적이 2건 필요한데 프로필에서 1건 찾음. 실적 인정 범위를 공고문에서 확인",
    });
    const two = checkRecords(rule, quote, [civil, homepage], YEAR);
    expect(two.status).toBe("pass");
    expect(two.note).toBe(`기준에 맞는 실적 2건(필요 2건). 가장 큰 실적은 '가람시 통합민원시스템 유지관리'(1억${NB}8,000만원)`);
  });

  it("N건 이상 with one of them at the period boundary → 확인필요", () => {
    const old = rec("나래시 유지관리", 90_000_000, 2023, ["유지관리"]);
    const c = checkRecords({ keywords: ["유지관리"], minAmount: 50_000_000, withinYears: 3 }, "정보시스템 유지관리 실적 2건 이상", [civil, old], YEAR);
    expect(c.note).toBe("기준에 맞는 실적 2건 중 일부가 기간 경계에 있음. 완료 월 확인");
  });

  it("합산 adds similar records up", () => {
    const rule = { keywords: ["유지관리"], minAmount: 250_000_000, withinYears: 3 };
    const quote = "정보시스템 유지관리 사업이행 실적(합산 금액 기준) 2.5억원 이상";
    const c = checkRecords(rule, quote, [civil, homepage], YEAR);
    expect(c).toEqual({ status: "pass", note: `유사 실적 2건 합산 2억${NB}7,200만원, 기준(2억${NB}5,000만원) 이상(공고문의 합산 기준)` });
    expect(checkRecords({ ...rule, minAmount: 300_000_000 }, quote, [civil, homepage], YEAR).note).toBe(
      `유사 실적 합산(2억${NB}7,200만원)이 기준(3억원)에 못 미침`,
    );
    // Without 합산 in the quote the largest single record decides.
    expect(checkRecords(rule, "정보시스템 유지관리 단일 계약 2.5억원 이상", [civil, homepage], YEAR).status).toBe("unknown");
  });

  it("a Latin keyword (AI) matches a title only as a word", () => {
    const ai = rec("AI 상담 챗봇 구축", 200_000_000, 2025, []);
    const maint = rec("Maintenance 구축", 200_000_000, 2025, []);
    const rule = { keywords: ["AI", "구축"], minAmount: 100_000_000, withinYears: 3 };
    expect(checkRecords(rule, "AI 구축 실적", [ai], YEAR).status).toBe("pass");
    expect(checkRecords(rule, "AI 구축 실적", [maint], YEAR).status).toBe("unknown");
  });

  it("a field the quote narrows (민원 → 무인민원발급기) needs a record naming it", () => {
    const rule = { keywords: ["유지보수", "민원"], minAmount: 20_000_000, withinYears: 3 };
    const quote = "최근 3년 이내 2천만원 이상의 전국 시․군․구청의 무인민원발급기 유지보수 용역 실적이 있는 업체";
    expect(checkRecords(rule, quote, [civil], YEAR)).toEqual({
      status: "unknown",
      note: `'가람시 통합민원시스템 유지관리'(1억${NB}8,000만원) 실적이 금액·기간은 맞지만 공고가 정한 분야(무인민원발급기)에 드는지 공고문에서 확인`,
    });
    const kiosk = rec("한빛구 무인민원발급기 유지보수", 30_000_000, 2025, ["유지보수"]);
    expect(checkRecords(rule, quote, [kiosk], YEAR).status).toBe("pass");
    // 홈페이지 as a word of its own is the field; 홈페이지 웹접근성 품질인증 is narrower.
    const web = { keywords: ["유지보수", "웹"], minAmount: 0, withinYears: 3 };
    expect(checkRecords(web, "웹 정보시스템 유지보수 실적", [homepage], YEAR).status).toBe("pass");
    expect(checkRecords(web, "웹접근성 품질인증마크 취득사업 실적", [homepage], YEAR).note).toContain("분야(웹접근성)");
  });

  it("only kinds of work: passes for 정보시스템 work in general, else 확인필요", () => {
    const rule = { keywords: ["유지보수"], minAmount: 20_000_000, withinYears: 5 };
    expect(checkRecords(rule, "정보시스템 유지보수 용역 20,000,000원", [civil], YEAR).status).toBe("pass");
    expect(checkRecords(rule, "민방위 경보시설 장비 유지보수 실적(유사한 실적 제외)", [civil], YEAR).note).toBe(
      `'가람시 통합민원시스템 유지관리'(1억${NB}8,000만원) 실적이 금액·기간은 맞지만 공고가 정한 유사 실적 범위에 드는지 공고문에서 확인`,
    );
    // 시험검사정보시스템 is one system, not 정보시스템 in general.
    expect(checkRecords(rule, "시험검사정보시스템 유지보수 실적", [civil], YEAR).status).toBe("unknown");
  });

  it("정보화·전산 are read from the quote, and fields named together must all match", () => {
    const sys = { keywords: ["운영", "유지보수", "전산"], minAmount: 150_000_000, withinYears: 3 };
    expect(checkRecords(sys, "전산시스템 운영 및 유지보수 관련 사업 실적 1.5억원 이상", [civil], YEAR).status).toBe("pass");
    expect(checkRecords(sys, "대학교 통합유지보수 실적 2억원 이상", [civil], YEAR).note).toContain("유사 실적 범위");

    const medical = { keywords: ["데이터", "플랫폼", "의료"], minAmount: 0, withinYears: 5 };
    const quote = "최근 5개년 이내 의료 분야 데이터 플랫폼 관련 과제 및 용역을 1건 이상 수행한 자";
    expect(checkRecords(medical, quote, [portal], YEAR).note).toContain("분야(플랫폼, 의료)");
    // Listed as alternatives, one of them is enough.
    const lms = { keywords: ["유지보수", "교육", "웹"], minAmount: 100_000_000, withinYears: 3 };
    const webCivil = rec("가람시 웹 민원 유지관리", 120_000_000, 2025, ["웹", "유지관리"]);
    expect(checkRecords(lms, "교육관리시스템(LMS) 또는 웹 정보시스템 구축·유지보수 실적", [webCivil], YEAR).status).toBe("pass");
    expect(checkRecords(lms, "교육관리시스템(LMS) 웹 정보시스템 구축 유지보수 실적", [webCivil], YEAR).note).toContain("분야(교육)");
  });
});
