import { describe, expect, it } from "vitest";
import { cleanText, cutAt, extensionOf, findQuote, looksReadable, matchKey, pageMarker } from "./text";

describe("cleanText", () => {
  it("tidies whitespace and control characters but keeps lines", () => {
    expect(cleanText("  가\t\t나 　다\r\n\r\n\r\n\r\n라\u0007​마  ")).toBe("가 나 다\n\n라마");
  });
});

describe("findQuote (quote verification)", () => {
  const doc = [
    `${pageMarker(3)}`,
    "제3조(입찰참가자격) ① 「소프트웨어 진흥법」 제58조에 따른",
    "소프트웨어사업자(컴퓨터관련서비스사업)로 등록한 자",
    "② 공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 유지관리 실적",
  ].join("\n");

  it("matches a verbatim quote across line breaks and spacing differences", () => {
    expect(findQuote("「소프트웨어 진흥법」 제58조에 따른 소프트웨어사업자(컴퓨터관련서비스사업)로 등록한 자", [doc])).toBe(0);
    expect(findQuote("공고일기준  최근 3년 이내   단일 계약금액 1억원 이상의", [doc])).toBe(0);
  });

  it("ignores our page markers on either side", () => {
    expect(findQuote(`${pageMarker(3)} 제3조(입찰참가자격) ①`, [doc])).toBe(0);
  });

  it("unifies look-alike punctuation", () => {
    expect(findQuote("『소프트웨어 진흥법』 제58조에 따른", [doc])).toBe(0);
  });

  it("rejects paraphrases, invented text and very short quotes", () => {
    expect(findQuote("최근 3년간 1억원 이상 유지관리 실적 보유", [doc])).toBe(-1);
    expect(findQuote("직접생산확인 증명서를 보유한 자", [doc])).toBe(-1);
    expect(findQuote("1억원", [doc])).toBe(-1);
    expect(findQuote("", [doc])).toBe(-1);
  });

  it("returns the index of the document that holds the quote", () => {
    expect(findQuote("유지관리 실적", ["다른 문서", doc])).toBe(1);
  });

  it("is case-insensitive for Latin text and NFKC-normalizes full-width forms", () => {
    expect(matchKey("ＩＳＯ ９００１")).toBe(matchKey("iso9001"));
  });
});

describe("looksReadable", () => {
  it("accepts Korean prose and rejects garbage or near-empty text", () => {
    expect(looksReadable("제3조(입찰참가자격) 소프트웨어사업자로 등록하고 최근 3년 이내 유지관리 실적이 있는 자")).toBe(true);
    expect(looksReadable("짧음")).toBe(false);
    expect(looksReadable("".repeat(20))).toBe(false);
  });
});

describe("cutAt / extensionOf", () => {
  it("cuts near a line boundary", () => {
    const s = `${"가".repeat(95)}\n${"나".repeat(20)}`;
    expect(cutAt(s, 100)).toBe("가".repeat(95));
    expect(cutAt("short", 100)).toBe("short");
  });

  it("reads extensions in lower case", () => {
    expect(extensionOf("입찰공고문.HWPX")).toBe("hwpx");
    expect(extensionOf("첨부 파일 1")).toBe("");
    expect(extensionOf("자료.tar.gz")).toBe("gz");
    expect(extensionOf("사업계획 v2.0")).toBe("");
    expect(extensionOf("첨부.7z")).toBe("7z");
  });
});
