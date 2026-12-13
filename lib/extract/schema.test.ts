import { describe, expect, it } from "vitest";
import { normalizeRule, toRequirement, validateExtraction } from "./schema";

const DOC = [
  "제3조(입찰참가자격)",
  "1. 소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자",
  "2. 「중소기업제품 구매촉진 및 판로지원에 관한 법률」에 따른 중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.",
  "3. 「정보시스템 유지관리 서비스」 직접생산확인 증명서를 보유한 자",
  "4. 공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자",
  "5. 신용평가등급 BBB 이상인 자",
  "6. 공동수급은 허용하지 않습니다.",
  "7. 서울특별시 또는 경기도에 본사를 둔 자",
].join("\n");

const item = (rule: unknown, quote: string, title = "항목", label = "제3조") => ({ title, rule, source: { label, quote } });

describe("validateExtraction", () => {
  it("shows a fragment the model copied as its whole sentence from the document", () => {
    const v = validateExtraction(
      { eligibilityFound: true, requirements: [item({ type: "directProduction", product: "정보시스템유지관리서비스" }, "유지관리 서비스」 직접생산확인", "직접생산확인")], summary: "", scope: [], keywords: [] },
      [DOC],
    );
    expect(v?.requirements[0]?.quote).toBe("「정보시스템 유지관리 서비스」 직접생산확인 증명서를 보유한 자");
  });


  it("keeps valid items and normalizes them to what the engine compares", () => {
    const v = validateExtraction(
      {
        eligibilityFound: true,
        requirements: [
          item({ type: "license", codes: ["1468"] }, "소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자", "업종(면허) 제한"),
          item({ type: "companySize", allowed: ["small", "micro", "medium"] }, "중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.", "중소기업자간 경쟁"),
          item({ type: "directProduction", product: "정보시스템 유지관리 서비스" }, "「정보시스템 유지관리 서비스」 직접생산확인 증명서를 보유한 자", "직접생산확인"),
          item({ type: "record", keywords: ["유지관리", "유지관리"], minAmount: 100000000, withinYears: 3 }, "최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자", "수행 실적"),
          item({ type: "credit", minGrade: "BBB 이상" }, "신용평가등급 BBB 이상인 자", "신용평가등급"),
          item({ type: "region", allowed: ["서울특별시", "경기도"] }, "서울특별시 또는 경기도에 본사를 둔 자", "참가 가능 지역"),
          item({ type: "manual", reason: "공동수급 불허" }, "공동수급은 허용하지 않습니다.", "공동수급"),
        ],
        summary: "  가상시   통합민원시스템 유지관리. ",
        scope: ["장애 대응", "장애 대응", "", 3, "정기 점검"],
        keywords: ["유지관리", "민원"],
      },
      [DOC],
    );
    expect(v).not.toBeNull();
    if (!v) return;
    expect(v.dropped).toBe(0);
    expect(v.downgraded).toBe(0);
    expect(v.requirements.map((r) => r.rule)).toEqual([
      { type: "license", anyOf: ["1468"] },
      { type: "companySize", allowed: ["micro", "small", "medium"] },
      { type: "directProduction", product: "정보시스템유지관리서비스" },
      { type: "record", keywords: ["유지관리"], minAmount: 100_000_000, withinYears: 3 },
      { type: "credit", minGrade: "BBB0" },
      { type: "region", allowed: ["서울", "경기"] },
      { type: "manual", reason: "공동수급 불허" },
    ]);
    expect(v.summary).toBe("가상시 통합민원시스템 유지관리.");
    expect(v.scope).toEqual(["장애 대응", "정기 점검"]);
    expect(v.requirements.every((r) => r.doc === 0)).toBe(true);
  });

  it("drops items whose quote is not in the documents, and malformed items", () => {
    const v = validateExtraction(
      {
        eligibilityFound: true,
        requirements: [
          item({ type: "record", keywords: ["유지관리"], minAmount: 1e8, withinYears: 3 }, "최근 5년 이내 2억원 이상 실적(지어낸 문장)"),
          item({ type: "nonsense" }, "소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자"),
          { title: "제목만" },
          "문자열",
          item({ type: "manual", reason: "공동수급" }, "공동수급은 허용하지 않습니다.", "   "),
        ],
        summary: "",
        scope: [],
        keywords: [],
      },
      [DOC],
    );
    expect(v?.requirements).toEqual([]);
    expect(v?.dropped).toBe(5);
  });

  it("turns values the engine would misread into manual checks", () => {
    const v = validateExtraction(
      {
        eligibilityFound: true,
        requirements: [item({ type: "license", codes: ["소프트웨어사업자"] }, "소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자")],
        summary: "",
        scope: [],
        keywords: [],
      },
      [DOC],
    );
    expect(v?.downgraded).toBe(1);
    expect(v?.requirements[0].rule.type).toBe("manual");
  });

  it("keeps 공통 조항 as general rules and drops an unknown clause", () => {
    const v = validateExtraction(
      {
        eligibilityFound: true,
        requirements: [
          item({ type: "general", clause: "jointBanned" }, "공동수급은 허용하지 않습니다.", "공동수급 불가"),
          item({ type: "general", clause: "somethingElse" }, "공동수급은 허용하지 않습니다.", "공동수급"),
        ],
        summary: "",
        scope: [],
        keywords: [],
      },
      [DOC],
    );
    expect(v?.requirements.map((r) => r.rule)).toEqual([{ type: "general", clause: "jointBanned" }]);
    expect(v?.dropped).toBe(1);
  });

  it("never files an agency-specific 수의계약 limit under the profile-wide disqualification clause", () => {
    const doc = [
      "가. 부정당업자로 입찰참가자격 제한을 받고 있지 않은 자",
      "나. 「공직자의 이해충돌 방지법」 제12조에 따른 수의계약 체결 제한 대상이 아닌 자",
      "다. 수의계약 배제사유에 해당하지 않는 자",
    ].join("\n");
    const v = validateExtraction(
      {
        eligibilityFound: true,
        requirements: [
          item({ type: "general", clause: "disqualification" }, "부정당업자로 입찰참가자격 제한을 받고 있지 않은 자", "부정당업자 제재"),
          item({ type: "general", clause: "disqualification" }, "「공직자의 이해충돌 방지법」 제12조에 따른 수의계약 체결 제한 대상이 아닌 자", "이해충돌"),
          item({ type: "general", clause: "disqualification" }, "수의계약 배제사유에 해당하지 않는 자", "배제사유"),
        ],
        summary: "",
        scope: [],
        keywords: [],
      },
      [doc],
    );
    expect(v?.requirements.map((r) => r.rule.type)).toEqual(["general", "manual", "manual"]);
    expect(v?.downgraded).toBe(2);
  });

  it("survives a partly broken answer and rejects a non-object", () => {
    expect(validateExtraction({ requirements: "nope" }, [DOC])).toMatchObject({ eligibilityFound: false, requirements: [], dropped: 0 });
    expect(validateExtraction(null, [DOC])).toBeNull();
    expect(validateExtraction("text", [DOC])).toBeNull();
  });
});

describe("normalizeRule", () => {
  it("reads 전국 / 제한 없음 as nationwide and keeps 시·군 names", () => {
    expect(normalizeRule({ type: "region", allowed: ["전국"] }).rule).toEqual({ type: "region", allowed: "nationwide" });
    expect(normalizeRule({ type: "region", allowed: [] }).rule).toEqual({ type: "region", allowed: "nationwide" });
    expect(normalizeRule({ type: "region", allowed: ["경기도 수원시"] }).rule).toEqual({ type: "region", allowed: ["경기도 수원시"] });
  });

  it("downgrades unusable records and credit grades", () => {
    expect(normalizeRule({ type: "record", keywords: [], minAmount: 0, withinYears: 3 }).downgraded).toBe(true);
    expect(normalizeRule({ type: "record", keywords: ["웹"], minAmount: 0, withinYears: 0 }).downgraded).toBe(true);
    expect(normalizeRule({ type: "credit", minGrade: "우수" }).downgraded).toBe(true);
    expect(normalizeRule({ type: "credit", minGrade: "bb+" }).rule).toEqual({ type: "credit", minGrade: "BB+" });
    expect(normalizeRule({ type: "companySize", allowed: [] }).downgraded).toBe(true);
  });
});

describe("toRequirement", () => {
  it("names the source file in the label once", () => {
    const base = { title: "실적", rule: { type: "manual" as const, reason: "r" }, quote: "q", doc: 0 };
    expect(toRequirement({ ...base, label: "제3조 4항" }, "x-record", "공고문.hwp").source).toEqual({ kind: "attachment", label: "공고문.hwp 제3조 4항", quote: "q" });
    expect(toRequirement({ ...base, label: "공고문.hwp 3쪽" }, "x-record", "공고문.hwp").source.label).toBe("공고문.hwp 3쪽");
  });
});
