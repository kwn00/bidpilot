import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { hwpxSectionText, parseDocument, sniff } from "./parse";
import { makeHwpx, makePdf, owpmlSection } from "./__fixtures__/build";

const fixture = (name: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url))));

describe("sniff", () => {
  it("decides the format from the bytes", async () => {
    expect(sniff(makePdf([["x"]]))).toBe("pdf");
    expect(sniff(fixture("minimal.hwp"))).toBe("cfb");
    expect(sniff(await makeHwpx([owpmlSection(["a"])]))).toBe("zip");
    expect(sniff(new TextEncoder().encode("HWP Document File V3.00"))).toBe("hwp3");
    expect(sniff(new TextEncoder().encode("  <!DOCTYPE html><html>"))).toBe("html");
    expect(sniff(new TextEncoder().encode("hello"), "text/html; charset=utf-8")).toBe("html");
    expect(sniff(new Uint8Array([1, 2, 3, 4]))).toBe("unknown");
  });
});

describe("PDF", () => {
  it("extracts text per page with page markers", async () => {
    const pdf = makePdf([
      ["Article 3 Eligibility of bidders", "Bidders must be registered under industry code 1468."],
      ["Article 4 Small business only", "Only small and medium enterprises may bid."],
    ]);
    const r = await parseDocument(pdf, "application/pdf");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("pdf");
    expect(r.text).toContain("〔1쪽〕");
    expect(r.text).toContain("〔2쪽〕");
    expect(r.text).toContain("industry code 1468.");
    expect(r.text.indexOf("Article 3")).toBeLessThan(r.text.indexOf("Article 4"));
    expect(r.chars).toBe(r.text.length);
  });

  it("calls a PDF without text unsupported (e.g. a scan)", async () => {
    const r = await parseDocument(makePdf([[]]));
    expect(r).toMatchObject({ ok: false, status: "unsupported", kind: "pdf" });
  });

  it("calls a broken PDF unsupported", async () => {
    const r = await parseDocument(new TextEncoder().encode("%PDF-1.4\nnot really a pdf"));
    expect(r.ok).toBe(false);
  });
});

describe("HWPX", () => {
  it("reads paragraphs and table cells in order, decoding entities", async () => {
    const hwpx = await makeHwpx([
      owpmlSection([
        "제3조(입찰참가자격) 다음 각 호의 요건을 모두 갖춘 자",
        "1. 소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468) & 직접생산확인 증명서 보유",
        [
          ["구분", "요건"],
          ["실적", "최근 3년 이내 1억원 이상"],
        ],
      ]),
    ]);
    const r = await parseDocument(hwpx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("hwpx");
    expect(r.text).toContain("제3조(입찰참가자격) 다음 각 호의 요건을 모두 갖춘 자");
    expect(r.text).toContain("업종코드 1468) & 직접생산확인");
    expect(r.text).toContain("최근 3년 이내 1억원 이상");
    expect(r.text.indexOf("구분")).toBeLessThan(r.text.indexOf("실적"));
    expect(r.text).not.toContain("〔구역"); // one section: no marker
  });

  it("marks sections when there are several, in numeric order", async () => {
    const hwpx = await makeHwpx(Array.from({ length: 11 }, (_, i) => owpmlSection([`구역 본문 ${i + 1}: 입찰참가자격에 관한 사항을 적은 문단입니다.`])));
    const r = await parseDocument(hwpx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text).toContain("〔구역 1〕");
    expect(r.text).toContain("〔구역 11〕");
    expect(r.text.indexOf("본문 2:")).toBeLessThan(r.text.indexOf("본문 10:"));
  });

  it("handles tabs and line breaks inside text runs", () => {
    const xml = `<hs:sec xmlns:hs="s" xmlns:hp="p"><hp:p><hp:run><hp:t>가<hp:tab/>나<hp:lineBreak/>다</hp:t></hp:run></hp:p></hs:sec>`;
    expect(hwpxSectionText(xml)).toBe("가\t나\n다\n");
  });

  it("refuses XML with a DOCTYPE (entity expansion)", async () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]><hs:sec xmlns:hs="s" xmlns:hp="p"><hp:p><hp:run><hp:t>&a;</hp:t></hp:run></hp:p></hs:sec>`;
    const r = await parseDocument(await makeHwpx([evil]));
    expect(r).toMatchObject({ ok: false, status: "unsupported", kind: "hwpx" });
  });

  it("does not read other ZIP files", async () => {
    const office = new JSZip();
    office.file("word/document.xml", "<w:document/>");
    const docx = await office.generateAsync({ type: "uint8array" });
    expect(await parseDocument(docx)).toMatchObject({ ok: false, status: "unsupported", error: "MS Office 문서는 읽지 않음" });

    const archive = new JSZip();
    archive.file("입찰공고문.hwp", "x");
    expect(await parseDocument(await archive.generateAsync({ type: "uint8array" }))).toMatchObject({ ok: false, status: "unsupported" });
  });
});

describe("HWP 5.0", () => {
  it("extracts paragraph text from a binary HWP (fixture from make-hwp5.mjs)", async () => {
    const r = await parseDocument(fixture("minimal.hwp"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("hwp");
    expect(r.text).toContain("제3조(입찰참가자격) 1. 「소프트웨어 진흥법」 제58조에 따른 소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자");
    expect(r.text).toContain("중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.");
    expect(r.text.split("\n").length).toBeGreaterThanOrEqual(4);
  });

  it("calls a CFB file that is not HWP unsupported", async () => {
    const bytes = fixture("minimal.hwp").slice();
    // Corrupt the FileHeader signature inside the container.
    const at = Buffer.from(bytes).indexOf("HWP Document File");
    expect(at).toBeGreaterThan(0);
    bytes[at] = 0x58;
    expect(await parseDocument(bytes)).toMatchObject({ ok: false, status: "unsupported" });
  });
});

describe("other inputs", () => {
  it("treats an HTML page as a failed (retryable) download", async () => {
    expect(await parseDocument(new TextEncoder().encode("<html><body>세션이 만료되었습니다</body></html>"))).toMatchObject({ ok: false, status: "failed" });
  });

  it("does not read HWP 3.0 or unknown bytes", async () => {
    expect(await parseDocument(new TextEncoder().encode("HWP Document File V3.00 \x1a\x01\x02"))).toMatchObject({ ok: false, status: "unsupported" });
    expect(await parseDocument(new Uint8Array(64))).toMatchObject({ ok: false, status: "unsupported" });
  });
});
