// Text extraction from notice attachments: PDF, HWPX, HWP 5.0, DOCX, and the
// documents of those kinds inside a ZIP archive.
//
// The format is decided by the bytes, not the file name (나라장터 file names
// often lack an extension or carry the wrong one):
//   %PDF-                    → PDF (unpdf: serverless PDF.js build)
//   PK.. with Contents/section*.xml → HWPX (jszip + fast-xml-parser)
//   PK.. with word/document.xml     → DOCX (same)
//   PK.. otherwise           → archive: up to MAX_ARCHIVE_DOCS documents in it,
//                              best name first (공고문, 제안요청서, ...), one level deep
//   D0 CF 11 E0 (CFB / OLE2) → HWP 5.0 (hwp-convert, pure TypeScript)
// Anything else (Excel, PowerPoint, HWP 3.0, images) is `unsupported`. Excel
// attachments are 산출내역서 / 설계내역서 (prices), not eligibility text.
// An HTML page instead of a file (an error or login page) is `failed`, so a
// later run tries again.
//
// Output keeps the reading order and inserts 〔N쪽〕 markers between PDF
// pages and 〔구역 N〕 markers between HWP/HWPX sections when there are
// several, so the model can cite a page. Text that does not look like real
// text (a scanned PDF, fonts without a Unicode map) is `unsupported`.

import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import type { DocKind } from "./types";
import { cleanText, cutAt, extensionOf, looksReadable, pageMarker, sectionMarker } from "./text";
import { attachmentScore } from "./select";

export const MAX_PDF_PAGES = 300;
/** Per-file text cap, far above the per-notice cap in claude.ts; only guards memory. */
export const MAX_FILE_CHARS = 600_000;
const PDF_TIMEOUT_MS = 30_000;
const MAX_XML_BYTES = 20 * 1024 * 1024;
const MAX_HWPX_TOTAL_BYTES = 60 * 1024 * 1024;
/** Documents read from one archive, best name first. */
export const MAX_ARCHIVE_DOCS = 3;
/** An archive listing more files than this is not opened (a zip bomb guard). */
const MAX_ARCHIVE_ENTRIES = 300;
/** A document in an archive larger than this (uncompressed) is not read. */
const MAX_ARCHIVE_DOC_BYTES = 30 * 1024 * 1024;
const ARCHIVE_DOC_EXT = new Set(["pdf", "hwp", "hwpx", "docx"]);

export type Detected = DocKind | "zip" | "cfb" | "hwp3" | "html" | "unknown";

export type ParseResult =
  | { ok: true; kind: DocKind; text: string; chars: number; cut: boolean }
  | { ok: false; status: "unsupported" | "failed"; kind?: DocKind; error: string; transient?: boolean };

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/** Format from the first bytes (and the Content-Type for HTML pages). */
export function sniff(bytes: Uint8Array, contentType?: string | null): Detected {
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "cfb";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return "zip";
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (head.includes("%PDF-")) return "pdf";
  if (head.startsWith("HWP Document File")) return "hwp3";
  const lead = head.replace(/^﻿|^ï»¿/, "").trimStart().slice(0, 64).toLowerCase();
  if (lead.startsWith("<!doctype html") || lead.startsWith("<html") || /text\/html/i.test(contentType ?? "")) return "html";
  return "unknown";
}

function finish(kind: DocKind, raw: string): ParseResult {
  const text = cleanText(raw);
  if (!looksReadable(text)) {
    return {
      ok: false,
      status: "unsupported",
      kind,
      error: kind === "pdf" ? "텍스트를 읽을 수 없음(스캔한 문서일 수 있음)" : "읽을 수 있는 본문이 없음",
    };
  }
  const cut = text.length > MAX_FILE_CHARS;
  const kept = cut ? cutAt(text, MAX_FILE_CHARS) : text;
  return { ok: true, kind, text: kept, chars: text.length, cut };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);

// ---- PDF --------------------------------------------------------------------------

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} 시간 초과`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export async function parsePdf(bytes: Uint8Array): Promise<ParseResult> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    // PDF.js may take ownership of the buffer; give it a copy.
    pdf = await withTimeout(getDocumentProxy(bytes.slice()), PDF_TIMEOUT_MS, "PDF 열기");
    if (pdf.numPages > MAX_PDF_PAGES) return { ok: false, status: "unsupported", kind: "pdf", error: `쪽수가 너무 많음(${pdf.numPages}쪽)` };
    const { text } = await withTimeout(extractText(pdf, { mergePages: false }), PDF_TIMEOUT_MS, "PDF 텍스트 추출");
    const pages = Array.isArray(text) ? text : [text];
    const raw = pages.length > 1 ? pages.map((t, i) => `${pageMarker(i + 1)}\n${t}`).join("\n\n") : (pages[0] ?? "");
    return finish("pdf", raw);
  } catch (err) {
    const msg = errText(err);
    if (/password|encrypt/i.test(msg)) return { ok: false, status: "unsupported", kind: "pdf", error: "암호가 걸린 PDF" };
    if (/시간 초과/.test(msg)) return { ok: false, status: "failed", kind: "pdf", error: msg };
    return { ok: false, status: "unsupported", kind: "pdf", error: `PDF를 읽지 못함(${msg})` };
  } finally {
    await pdf?.cleanup().catch(() => undefined);
  }
}

// ---- HWPX -------------------------------------------------------------------------

type XmlNode = { [key: string]: XmlNode[] | string | undefined };

const xml = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: true,
  trimValues: false,
  parseTagValue: false,
  processEntities: true,
  htmlEntities: false,
});

const localName = (tag: string) => tag.slice(tag.lastIndexOf(":") + 1);
/** Elements whose content is layout or settings, never body text. */
const SKIP = new Set(["secPr", "linesegarray", "colPr", "pagePr", "footNotePr", "endNotePr", "pageBorderFill", "shapeComment"]);

function collectText(nodes: XmlNode[], out: string[], inText = false): void {
  for (const node of nodes) {
    for (const [tag, value] of Object.entries(node)) {
      if (tag === "#text") {
        if (inText && typeof value === "string") out.push(value);
        continue;
      }
      if (tag === ":@" || !Array.isArray(value)) continue;
      const name = localName(tag);
      if (SKIP.has(name)) continue;
      if (inText) {
        if (name === "tab") out.push("\t");
        else if (name === "lineBreak") out.push("\n");
        else if (name === "nbSpace" || name === "fwSpace") out.push(" ");
        else if (name === "hyphen") out.push("-");
      }
      collectText(value, out, inText || name === "t");
      if (name === "p" || name === "tr") out.push("\n");
      else if (name === "tc") out.push(" ");
    }
  }
}

/** Plain text of one OWPML section XML (hs:sec). Exported for tests. */
export function hwpxSectionText(source: string): string {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("DOCTYPE/ENTITY 선언이 있는 XML은 읽지 않음");
  const out: string[] = [];
  collectText(xml.parse(source) as XmlNode[], out);
  return out.join("");
}

/** JSZip keeps the declared uncompressed size on a private field; read it when present. */
function declaredSize(file: JSZip.JSZipObject): number | null {
  const data = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data;
  return typeof data?.uncompressedSize === "number" ? data.uncompressedSize : null;
}

function sectionFiles(zip: JSZip): JSZip.JSZipObject[] {
  return Object.values(zip.files)
    .filter((f) => !f.dir && /^Contents\/section\d+\.xml$/i.test(f.name))
    .sort((a, b) => Number(/(\d+)\.xml$/i.exec(a.name)?.[1]) - Number(/(\d+)\.xml$/i.exec(b.name)?.[1]));
}

export async function parseHwpx(zip: JSZip): Promise<ParseResult> {
  const files = sectionFiles(zip);
  if (files.length === 0) return { ok: false, status: "unsupported", kind: "hwpx", error: "HWPX 본문(Contents/section*.xml)이 없음" };
  let total = 0;
  for (const f of files) {
    const size = declaredSize(f);
    if (size !== null && size > MAX_XML_BYTES) return { ok: false, status: "unsupported", kind: "hwpx", error: "본문 XML이 너무 큼" };
    total += size ?? 0;
  }
  if (total > MAX_HWPX_TOTAL_BYTES) return { ok: false, status: "unsupported", kind: "hwpx", error: "본문 XML이 너무 큼" };
  try {
    const parts: string[] = [];
    for (const [i, f] of files.entries()) {
      const source = await f.async("string");
      if (source.length > MAX_XML_BYTES) return { ok: false, status: "unsupported", kind: "hwpx", error: "본문 XML이 너무 큼" };
      const body = hwpxSectionText(source);
      parts.push(files.length > 1 ? `${sectionMarker(i + 1)}\n${body}` : body);
    }
    return finish("hwpx", parts.join("\n\n"));
  } catch (err) {
    return { ok: false, status: "unsupported", kind: "hwpx", error: `HWPX를 읽지 못함(${errText(err)})` };
  }
}

// ---- DOCX -------------------------------------------------------------------------

/** Text of word/document.xml: w:t runs, a line per w:p, cells of a w:tr side by side. */
export async function parseDocx(zip: JSZip): Promise<ParseResult> {
  const doc = zip.file("word/document.xml");
  if (!doc) return { ok: false, status: "unsupported", kind: "docx", error: "Word 본문(word/document.xml)이 없음" };
  const size = declaredSize(doc);
  if (size !== null && size > MAX_XML_BYTES) return { ok: false, status: "unsupported", kind: "docx", error: "본문 XML이 너무 큼" };
  try {
    const source = await doc.async("string");
    if (source.length > MAX_XML_BYTES) return { ok: false, status: "unsupported", kind: "docx", error: "본문 XML이 너무 큼" };
    // Same element names as OWPML where it matters: t (text), p (paragraph), tr / tc (table).
    return finish("docx", hwpxSectionText(source));
  } catch (err) {
    return { ok: false, status: "unsupported", kind: "docx", error: `Word 문서를 읽지 못함(${errText(err)})` };
  }
}

// ---- ZIP archives -----------------------------------------------------------------

/**
 * File names in a ZIP without the UTF-8 flag are usually CP949 (Windows in Korean).
 * JSZip calls this only for those names; valid UTF-8 is kept as is.
 */
export function decodeZipName(bytes: ArrayLike<number> | string[]): string {
  const u8 = Uint8Array.from(Array.from(bytes as ArrayLike<number | string>, (b) => (typeof b === "string" ? b.charCodeAt(0) : b)));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    return new TextDecoder("euc-kr").decode(u8);
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Up to MAX_ARCHIVE_DOCS documents (PDF, HWP, HWPX, DOCX) of an archive, ranked
 * by name like the attachments themselves, each under a 〔압축 파일 안: name〕
 * line. Archives inside the archive are not opened.
 */
async function parseArchive(zip: JSZip): Promise<ParseResult> {
  const entries = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)__MACOSX\//.test(f.name) && !baseName(f.name).startsWith("._"));
  if (entries.length > MAX_ARCHIVE_ENTRIES) return { ok: false, status: "unsupported", kind: "zip", error: `압축 파일 안 파일이 너무 많음(${entries.length}개)` };
  const docs = entries
    .map((f, i) => ({ f, i, name: baseName(f.name) }))
    .filter((e) => ARCHIVE_DOC_EXT.has(extensionOf(e.name)))
    .sort((a, b) => attachmentScore(a.name) - attachmentScore(b.name) || a.i - b.i);
  if (docs.length === 0) return { ok: false, status: "unsupported", kind: "zip", error: "압축 파일 안에 읽을 수 있는 문서가 없음" };

  const parts: string[] = [];
  const errors: string[] = [];
  let failed = false;
  for (const { f, name } of docs.slice(0, MAX_ARCHIVE_DOCS)) {
    const size = declaredSize(f);
    if (size !== null && size > MAX_ARCHIVE_DOC_BYTES) {
      errors.push(`${name}: 파일이 너무 큼`);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await f.async("uint8array");
    } catch (err) {
      errors.push(`${name}: ${errText(err)}`);
      continue;
    }
    if (bytes.length > MAX_ARCHIVE_DOC_BYTES) {
      errors.push(`${name}: 파일이 너무 큼`);
      continue;
    }
    const r = await parseDocument(bytes, null, false);
    if (r.ok) parts.push(`〔압축 파일 안: ${name}〕\n${r.text}`);
    else {
      if (r.status === "failed") failed = true;
      errors.push(`${name}: ${r.error}`);
    }
  }
  if (parts.length === 0) {
    return { ok: false, status: failed ? "failed" : "unsupported", kind: "zip", error: `압축 파일 안 문서를 읽지 못함(${errors[0] ?? "읽을 문서 없음"})`.slice(0, 200) };
  }
  const text = parts.join("\n\n");
  const cut = text.length > MAX_FILE_CHARS;
  return { ok: true, kind: "zip", text: cut ? cutAt(text, MAX_FILE_CHARS) : text, chars: text.length, cut };
}

// ---- HWP 5.0 ----------------------------------------------------------------------

const SECTION_SENTINEL = "\n\u0001\u0002section\u0002\u0001\n";

export async function parseHwp(bytes: Uint8Array): Promise<ParseResult> {
  const hwp = await import("hwp-convert");
  try {
    const raw = await hwp.hwpToText(bytes, { paragraphSeparator: "\n", sectionSeparator: SECTION_SENTINEL });
    const sections = raw.split(SECTION_SENTINEL);
    const text = sections.length > 1 ? sections.map((s, i) => `${sectionMarker(i + 1)}\n${s}`).join("\n\n") : raw;
    return finish("hwp", text);
  } catch (err) {
    if (err instanceof hwp.HwpEncryptedError) return { ok: false, status: "unsupported", kind: "hwp", error: "암호가 걸린 HWP" };
    if (err instanceof hwp.HwpUnsupportedError) return { ok: false, status: "unsupported", kind: "hwp", error: errText(err) };
    if (err instanceof hwp.HwpInvalidFormatError) return { ok: false, status: "unsupported", error: "HWP 문서가 아님" };
    return { ok: false, status: "unsupported", kind: "hwp", error: `HWP를 읽지 못함(${errText(err)})` };
  }
}

// ---- entry point ------------------------------------------------------------------

/**
 * Extract text from downloaded attachment bytes. Never throws. `archives`:
 * whether a ZIP that is neither HWPX nor DOCX is opened as an archive (false
 * for a file inside an archive).
 */
export async function parseDocument(bytes: Uint8Array, contentType?: string | null, archives = true): Promise<ParseResult> {
  const kind = sniff(bytes, contentType);
  switch (kind) {
    case "pdf":
      return parsePdf(bytes);
    case "cfb":
      return parseHwp(bytes);
    case "zip": {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(bytes, { decodeFileName: decodeZipName });
      } catch (err) {
        return { ok: false, status: "unsupported", error: `ZIP을 열지 못함(${errText(err)})` };
      }
      if (sectionFiles(zip).length > 0) return parseHwpx(zip);
      if (zip.file("word/document.xml")) return parseDocx(zip);
      if (Object.keys(zip.files).some((n) => /^(xl|ppt)\//.test(n))) {
        return { ok: false, status: "unsupported", error: "Excel·PowerPoint 문서는 읽지 않음" };
      }
      if (!archives) return { ok: false, status: "unsupported", error: "압축 파일 안의 압축 파일은 열지 않음" };
      return parseArchive(zip);
    }
    case "hwp3":
      return { ok: false, status: "unsupported", error: "HWP 3.0 문서는 읽지 않음" };
    case "html":
      // Often a maintenance or error page of the file server: worth another try later.
      return { ok: false, status: "failed", error: "파일 대신 웹 페이지를 받음(오류 또는 로그인 페이지)", transient: true };
    default:
      return { ok: false, status: "unsupported", error: "알 수 없는 파일 형식" };
  }
}
