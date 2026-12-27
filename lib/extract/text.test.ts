import { describe, expect, it } from "vitest";
import { QUOTE_WIDEN_MAX, cleanText, cutAt, extensionOf, findQuote, looksReadable, matchKey, pageMarker, widenQuote, dropLoneSurrogates } from "./text";

describe("cleanText", () => {
  it("tidies whitespace and control characters but keeps lines", () => {
    expect(cleanText("  가\t\t나 　다\r\n\r\n\r\n\r\n라\u0007​마  ")).toBe("가 나 다\n\n라마");
  });
});

describe("unpaired surrogates (the Claude API rejects a request that holds one)", () => {
  const high = "\ud83d";
  const low = "\ude00";
  it("drops the half of a pair and keeps whole pairs", () => {
    expect(dropLoneSurrogates(`가${high}나${low}다${high}${low}라${high}`)).toBe(`가나다${high}${low}라`);
    expect(dropLoneSurrogates(`${high}${high}${low}`)).toBe(`${high}${low}`);
  });
  it("cleanText output always survives a JSON round trip as UTF-8", () => {
    const text = cleanText(`입찰${high}참가자격 ${low}제한`);
    expect(text).toBe("입찰참가자격 제한");
    expect(JSON.stringify(text)).not.toMatch(/\\ud[89a-f]/i);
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

describe("widenQuote (a fragment shown as the whole sentence)", () => {
  const doc = [
    pageMarker(2),
    "가. 입찰참가자격",
    "1) 중소기업자간 경쟁제품 직접생산확인 기준에 따라 정보시스템유지관리서비스 직접생산확인증명서를 소지한 자. 단, 공동수급체는 구성원 모두 소지해야 함.",
    "2) 공고일 전일부터 입찰일까지 소프트웨어사업자로 신고한 자",
  ].join("\n");

  it("widens a fragment cut in the middle of a sentence to the sentence", () => {
    expect(widenQuote("정보시스템유지관리서비스 직접생산확인증명서를", doc, 600)).toBe(
      "1) 중소기업자간 경쟁제품 직접생산확인 기준에 따라 정보시스템유지관리서비스 직접생산확인증명서를 소지한 자.",
    );
  });

  it("starts after the previous sentence and stops at the line end", () => {
    expect(widenQuote("공동수급체는 구성원 모두", doc, 600)).toBe("단, 공동수급체는 구성원 모두 소지해야 함.");
    expect(widenQuote("입찰일까지 소프트웨어사업자로", doc, 600)).toBe("2) 공고일 전일부터 입찰일까지 소프트웨어사업자로 신고한 자");
  });

  it("leaves a whole line or sentence as it is (spacing from the document)", () => {
    expect(widenQuote("2) 공고일 전일부터 입찰일까지 소프트웨어사업자로 신고한 자", doc, 600)).toBe("2) 공고일 전일부터 입찰일까지 소프트웨어사업자로 신고한 자");
    expect(widenQuote("가. 입찰참가자격", doc, 600)).toBe("가. 입찰참가자격");
  });

  it("matches across spacing and line-break differences and drops our page markers", () => {
    const pdf = `제3조(입찰참가자격) ① 「소프트웨어 진흥법」에 따른\n${pageMarker(4)}\n소프트웨어사업자로 등록한 자`;
    expect(widenQuote("「소프트웨어진흥법」에 따른 소프트웨어사업자로", pdf, 600)).toBe("제3조(입찰참가자격) ① 「소프트웨어 진흥법」에 따른 소프트웨어사업자로 등록한 자");
  });

  it("marks a side with no boundary nearby with …", () => {
    const long = `${"가".repeat(QUOTE_WIDEN_MAX + 20)} 직접생산확인증명서를 소지한 자.`;
    expect(widenQuote("직접생산확인증명서를 소지한", long, 600)).toBe("…직접생산확인증명서를 소지한 자.");
  });

  it("keeps the quote when it cannot be located or the sentence is too long", () => {
    expect(widenQuote("문서에 없는 문장입니다", doc, 600)).toBe("문서에 없는 문장입니다");
    expect(widenQuote("정보시스템유지관리서비스 직접생산확인증명서를", doc, 30)).toBe("정보시스템유지관리서비스 직접생산확인증명서를");
  });
});
