import { describe, expect, it } from "vitest";
import { attachmentReads, attachmentsWithReads, describeFile } from "./attachments";

describe("describeFile (what the extraction job made of a file, in plain words)", () => {
  it("reads the job's statuses and short errors", () => {
    expect(describeFile({ name: "공고문.pdf", status: "ok" })).toEqual({ state: "read" });
    expect(describeFile({ name: "제안요청서.pdf", status: "ok", error: "파일 텍스트가 길어 앞부분만 사용" })).toEqual({ state: "partial", reason: "길어서 앞부분만 읽음" });
    expect(describeFile({ name: "과업지시서.hwp", status: "skipped", error: "공고당 최대 4개만 읽음" })).toEqual({ state: "unread", reason: "공고당 4개까지만 읽어서 건너뜀" });
    expect(describeFile({ name: "첨부.zip", status: "skipped", error: "압축 파일(.zip)은 읽지 않음" }).reason).toBe("압축 파일을 열지 않음");
    expect(describeFile({ name: "첨부.7z", status: "skipped", error: "압축 파일(.7z)은 읽지 않음" }).reason).toBe("7Z 압축 파일은 자동으로 읽지 않음");
    expect(describeFile({ name: "산출내역서.xlsx", status: "skipped", error: "읽지 않는 형식(.xlsx)" }).reason).toBe("XLSX 파일은 자동으로 읽지 않음");
    expect(describeFile({ name: "공고문.pdf", status: "unsupported", error: "텍스트를 읽을 수 없음(스캔한 문서일 수 있음)" }).reason).toBe("스캔한 이미지 문서라 글자를 읽지 못함");
    expect(describeFile({ name: "a.pdf", status: "unsupported", error: "암호가 걸린 PDF" }).reason).toBe("암호가 걸린 문서라 읽지 못함");
    expect(describeFile({ name: "a.pdf", status: "unsupported", error: "쪽수가 너무 많음(400쪽)" }).reason).toBe("쪽수가 너무 많아 읽지 않음");
    expect(describeFile({ name: "a", status: "unsupported", error: "MS Office 문서는 읽지 않음" }).reason).toBe("엑셀·워드 문서는 자동으로 읽지 않음");
    expect(describeFile({ name: "a", status: "unsupported", error: "Excel·PowerPoint 문서는 읽지 않음" }).reason).toBe("엑셀·파워포인트 문서는 자동으로 읽지 않음");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "압축 파일 안에 읽을 수 있는 문서가 없음" }).reason).toBe("압축 파일 안에 읽을 수 있는 문서가 없음");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "압축 파일 안 파일이 너무 많음(400개)" }).reason).toBe("압축 파일 안 파일이 너무 많아 열지 않음");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "압축 파일 안 문서를 읽지 못함(공고문.pdf: 텍스트를 읽을 수 없음(스캔한 문서일 수 있음))" }).reason).toBe("압축 파일 안 문서가 스캔한 이미지라 읽지 못함");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "압축 파일 안 문서를 읽지 못함(공고문.hwp: HWP를 읽지 못함(x))" }).reason).toBe("압축 파일 안 문서를 읽지 못함");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "ZIP을 열지 못함(bad)" }).reason).toBe("압축 파일을 열지 못함");
    expect(describeFile({ name: "a.zip", status: "unsupported", error: "압축 파일은 읽지 않음" }).reason).toBe("압축 파일을 열지 않음");
    expect(describeFile({ name: "a.hwp", status: "unsupported", error: "HWP를 읽지 못함(oops)" }).reason).toBe("파일 형식을 읽지 못함");
    expect(describeFile({ name: "a.hwp", status: "failed", error: "시간 초과" }).reason).toBe("내려받거나 여는 중 오류가 나서 읽지 못함");
    expect(describeFile({ name: "a.hwp", status: "blocked", error: "허용하지 않는 호스트(x)" }).reason).toBe("나라장터 첨부 주소가 아니라 열지 않음");
  });

  it("never reports a file as read unless the job said ok", () => {
    expect(describeFile({ name: "a.pdf" }).state).toBe("unread");
    expect(describeFile({ name: "a.pdf", status: "weird" }).state).toBe("unread");
  });
});

describe("attachmentReads / attachmentsWithReads", () => {
  const files = [
    { name: "공고문.pdf", url: "https://www.g2b.go.kr/f/1", status: "ok" },
    { name: "공고문.pdf", url: "https://www.g2b.go.kr/f/1", status: "ok" },
    { name: "규격서.pdf", url: "https://www.g2b.go.kr/f/2", status: "unsupported", error: "텍스트를 읽을 수 없음(스캔한 문서일 수 있음)" },
    { name: "이름만.hwp", status: "failed" },
  ];

  it("keeps one reading per file", () => {
    expect(attachmentReads(files).map((r) => [r.name, r.state])).toEqual([
      ["공고문.pdf", "read"],
      ["규격서.pdf", "unread"],
      ["이름만.hwp", "unread"],
    ]);
  });

  it("pairs each attachment with its reading by URL, then by name, and appends readings of files no longer listed", () => {
    const rows = attachmentsWithReads(
      [
        { name: "공고문(수정).pdf", url: "https://www.g2b.go.kr/f/1" },
        { name: "이름만.hwp", url: "https://www.g2b.go.kr/f/9" },
        { name: "서식.hwp", url: "https://www.g2b.go.kr/f/3" },
      ],
      attachmentReads(files),
    );
    expect(rows.map((r) => [r.name, r.read?.state])).toEqual([
      ["공고문(수정).pdf", "read"],
      ["이름만.hwp", "unread"],
      ["서식.hwp", undefined],
      ["규격서.pdf", "unread"],
    ]);
  });
});
