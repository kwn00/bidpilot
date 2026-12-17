import { describe, expect, it } from "vitest";
import { buildUserMessage, MAX_INPUT_CHARS } from "./prompt";
import type { ExtractedDoc } from "./types";

const facts = { title: "통합민원시스템 유지관리", no: "R26BK00000001", agency: "가상시", apiRequirements: [] };
const doc = (name: string, text: string): ExtractedDoc => ({ name, kind: "hwp", text });
const long = (n: number) => Array.from({ length: n }, (_, i) => `과업 설명 ${i + 1}: 정기 점검과 장애 대응 절차를 수행한다.`).join("\n");

describe("buildUserMessage", () => {
  it("sends short documents whole", () => {
    const m = buildUserMessage(facts, [doc("입찰공고문.hwp", "제3조(입찰참가자격) 중소기업자만 참가")]);
    expect(m).toMatchObject({ truncated: false, missed: false, sent: [21] });
    expect(m.text).toContain('<document index="1" name="입찰공고문.hwp">');
    expect(m.text).not.toContain("〔중략〕");
  });

  it("keeps the documents under the cap and keeps every document's eligibility passage", () => {
    const notice = `입찰공고\n제3조(입찰참가자격) 소프트웨어사업자(업종코드 1468)\n${long(3_000)}`;
    const rfp = `제안요청서\n${long(3_000)}\n참가자격: 최근 3년 이내 유지관리 실적\n${long(3_000)}`;
    const m = buildUserMessage(facts, [doc("입찰공고문.hwp", notice), doc("제안요청서.pdf", rfp)]);
    expect(m.truncated).toBe(true);
    expect(m.sent.reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(MAX_INPUT_CHARS + 500);
    expect(m.text).toContain("업종코드 1468");
    expect(m.text).toContain("최근 3년 이내 유지관리 실적");
    expect(m.text).toContain('name="제안요청서.pdf" excerpt="true"');
    expect(m.text).toContain("〔중략〕은 생략된 부분");
  });

  it("stays under 100K tokens at the measured worst ratio of 1.15 tokens per character", () => {
    const docs = [doc("a.hwp", long(5_000)), doc("b.pdf", long(5_000)), doc("c.pdf", long(5_000))];
    const m = buildUserMessage(facts, docs);
    const systemAndFacts = 8_000;
    expect(m.text.length * 1.15 + systemAndFacts).toBeLessThan(100_000);
  });
});
