import { describe, expect, it } from "vitest";
import { manualKind } from "./paperwork";
import type { Requirement } from "./types";

const manual = (title: string, reason: string, quote: string, id = "m1"): Requirement => ({
  id,
  title,
  rule: { type: "manual", reason },
  source: { kind: "attachment", label: "입찰공고문", quote },
});

describe("manualKind", () => {
  it("reads a 제조사 기술지원확약서 as a document to obtain", () => {
    expect(
      manualKind(manual("제조사 기술지원확약서", "제조사의 기술지원확약서를 계약 전에 제출할 수 있는지 확인", "제조사 또는 공급사의 기술지원확약서를 계약체결 시 제출")),
    ).toBe("document");
    expect(
      manualKind(manual("원제조사 기술지원 협약", "사용협약이 가능한지 확인", "‘물품공급 및 기술지원협약’이 체결되어 있으므로 원제조사와 사용협약이 가능한 업체")),
    ).toBe("document");
    expect(
      manualKind(manual("하도급대금 직불조건부 확약서", "위반 통보 이력이 있으면 제출", "‘하도급대금 직불조건부 입찰참가 확약서’를 제출한 경우에 한하여")),
    ).toBe("document");
  });

  it("keeps a capability that only mentions a 확약서 as an ordinary item", () => {
    expect(
      manualKind(manual("개발도구 기술인력 보유", "기술인력 보유 여부 확인", "개발도구의 기술인력을 보유한 업체(기술지원 확약서 제출)")),
    ).toBeNull();
    expect(
      manualKind(manual("유지보수 요원 경력 증명", "경력 확인", "경력사실 증명원(기술지원 확약서 제출 제조사에서 발급)")),
    ).toBeNull();
  });

  it("reads the extractor's own items (x-manual ids)", () => {
    expect(manualKind(manual("청렴계약이행서약서 제출", "확인", "청렴계약이행서약서를 제출하여야 함", "x-manual-2"))).toBe("pledge");
  });

  it("reads 청렴계약 and 이의 없음 확약 as pledges any bidder signs", () => {
    expect(
      manualKind(manual("청렴계약이행서약서 제출", "서약서 제출 여부 확인", "청렴계약이행서약서를 제출하여야 입찰에 참가할 수 있으며")),
    ).toBe("pledge");
    expect(
      manualKind(manual("선정방식 이의 없음 확약", "확약서 제출 여부 확인", "제안서 제출 시 선정방식과 평가방식에 이의가 없음을 확약한 업체(확약서 제출)")),
    ).toBe("pledge");
  });

  it("does not take a pledge title over a quote about something else", () => {
    expect(
      manualKind(manual("공동수급 시 청렴계약 및 서약", "확인 필요", "중·소기업·소상공인 확인서가 확인이 안 될 경우 입찰 참가 자격이 없는 것으로 간주함")),
    ).toBeNull();
    expect(manualKind(manual("청렴계약 제재 조건", "확인 필요", "담합 등 공정한 경쟁을 방해하는 행위시에는 부정당업자 제재"))).toBeNull();
    expect(manualKind(manual("이해충돌 수의계약 제한", "확인 필요", "이해충돌 방지법 제12조, 청렴계약 대상"))).toBeNull();
  });

  it("reads items the reader called 평가·배점 items as not 참가자격", () => {
    expect(
      manualKind(manual("수행 실적", "제안서 평가 배점 기준의 실적은 배점 항목이므로 참가자격이 아님.", "사업수행실적: 최근 3년간 개발 실적")),
    ).toBe("notRequirement");
    expect(
      manualKind(manual("수행 실적", "평가 항목의 유사사업 실적은 배점 기준이며 참가자격 요건으로 명시되지 않아 확인 필요", "최근 3년 이내 유사사업 실적")),
    ).toBe("notRequirement");
  });

  it("keeps it 확인필요 when the reader was unsure", () => {
    expect(
      manualKind(manual("공공기관 유사용역 실적", "참가자격 조항으로 명시되지 않아, 실적 요건이 참가자격인지 평가항목인지 확인이 필요합니다.", "최근 3년 이내 실적증명서")),
    ).toBeNull();
    expect(
      manualKind(manual("수행 실적", "정량평가 항목이며 입찰참가자격 요건이 아니므로 확인할 필요가 있는지 문서상 명확하지 않음.", "실적 범위")),
    ).toBeNull();
  });

  it("leaves rules, markers and ordinary items alone", () => {
    const license: Requirement = { ...manual("업종", "", "청렴계약"), rule: { type: "license", anyOf: ["1468"] } };
    expect(manualKind(license)).toBeNull();
    expect(manualKind(manual("읽지 못한 첨부 문서", "읽지 못함", "자동으로 읽지 못한 첨부: 청렴계약 이행각서.pdf", "x-unread"))).toBeNull();
    expect(manualKind(manual("읽지 못한 첨부 문서", "읽지 못함", "자동으로 읽지 못한 첨부: 기술지원확약서.pdf", "x-unread-2"))).toBeNull();
    expect(manualKind(manual("공동수급 구성 조건", "구성원 5개 이하인지 확인", "공동수급 구성원을 5개 이하로"))).toBeNull();
  });
});
