// Text helpers for attachment extraction. Pure: no I/O.
//
// Two kinds of normalization:
// - cleanText(): what we store and send to the model. Whitespace is tidied,
//   control characters removed, line structure and our position markers kept.
// - matchKey(): what quote verification compares. Every whitespace character
//   and our markers are removed and look-alike punctuation is unified, so a
//   quote still matches when PDF or HWP extraction broke a line or a space
//   differently from how the model copied it. Characters are never dropped
//   otherwise: a paraphrase does not match.

/** Position marker inserted between pages (PDF) or sections (HWP, HWPX). */
export function pageMarker(n: number): string {
  return `〔${n}쪽〕`;
}

export function sectionMarker(n: number): string {
  return `〔구역 ${n}〕`;
}

const MARKER_RE = /〔(?:\d{1,4}쪽|구역 \d{1,4})〕/g;

// C0/C1 controls except tab and newline, zero-width characters, BOM.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‍⁠﻿]/g;

// Half of a surrogate pair on its own: some PDF and HWP fonts yield one. JSON.stringify sends it
// as a bare \ud8xx escape, and the Claude API rejects the whole request (HTTP 400, "lone
// leading surrogate"), so the notice would fail the same way on every attempt.
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** `s` without unpaired surrogates (whole pairs, e.g. rare Hanja or emoji, are kept). */
export function dropLoneSurrogates(s: string): string {
  return s.replace(LONE_SURROGATE_RE, "");
}

/** Tidy extracted text: NFC, no control characters or unpaired surrogates, single spaces, at most one blank line in a row. */
export function cleanText(raw: string): string {
  return dropLoneSurrogates(raw)
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_RE, "")
    .replace(/[\t  -   　]+/g, " ")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Comparison key for quote verification (see the header comment). */
export function matchKey(s: string): string {
  return s
    .normalize("NFKC")
    .replace(MARKER_RE, "")
    .replace(CONTROL_RE, "")
    .replace(/\s+/g, "")
    .replace(/[·ㆍ‧•∙・]/g, "·")
    .replace(/[‐‑‒–—―−﹣－]/g, "-")
    .replace(/[“”„‟″〃]/g, '"')
    .replace(/[‘’‛′`]/g, "'")
    .replace(/[「『]/g, "「")
    .replace(/[」』]/g, "」")
    .toLowerCase();
}

/** Shortest quote (in key characters) we accept as evidence. */
export const MIN_QUOTE_KEY_LENGTH = 6;

/**
 * Index of the first document whose text contains `quote` (after
 * normalization), or -1. Quotes too short to be evidence never match.
 */
export function findQuote(quote: string, documents: readonly string[]): number {
  const key = matchKey(quote);
  if (key.length < MIN_QUOTE_KEY_LENGTH) return -1;
  for (let i = 0; i < documents.length; i++) {
    if (matchKey(documents[i]).includes(key)) return i;
  }
  return -1;
}

/** Characters a quote may be widened by on each side to reach the start or end of its sentence. */
export const QUOTE_WIDEN_MAX = 160;

const SENTENCE_END = /[.。!?]/;

/**
 * `quote` widened to the whole sentence or line it stands in within `doc`.
 * The model sometimes copies a fragment that starts or stops in the middle of
 * a sentence; shown alone, it reads as if the screen cut it off. The text is
 * taken from `doc` (our markers removed, whitespace collapsed). A side with no
 * sentence end or line break within QUOTE_WIDEN_MAX characters is left where
 * the quote was cut and marked with "…". Returns `quote` unchanged when it
 * cannot be located character for character, or when the result would be
 * longer than `max`.
 */
export function widenQuote(quote: string, doc: string, max: number): string {
  const qkey = matchKey(quote);
  if (qkey.length < MIN_QUOTE_KEY_LENGTH) return quote;
  // Key of `doc` built character by character, with each key character's source range.
  const skip = new Uint8Array(doc.length);
  for (const m of doc.matchAll(MARKER_RE)) skip.fill(1, m.index, m.index + m[0].length);
  let key = "";
  const from: number[] = [];
  const to: number[] = [];
  for (let i = 0; i < doc.length; ) {
    const ch = String.fromCodePoint(doc.codePointAt(i)!);
    const next = i + ch.length;
    if (!skip[i]) {
      for (const k of matchKey(ch)) {
        key += k;
        from.push(i);
        to.push(next);
      }
    }
    i = next;
  }
  const at = key.indexOf(qkey);
  if (at === -1) return quote;
  const qStart = from[at];
  const qEnd = to[at + qkey.length - 1];

  const isBreak = (i: number) => doc[i] === "\n" || doc[i] === "〔" || doc[i] === "〕";
  const endsSentence = (i: number) => SENTENCE_END.test(doc[i]) && (i + 1 >= doc.length || /\s/.test(doc[i + 1]));

  let start = qStart;
  let head = "";
  // Already at a boundary: the text start, a line break or a sentence end, spaces aside.
  let before = start - 1;
  while (before >= 0 && doc[before] !== "\n" && /\s/.test(doc[before])) before--;
  if (before >= 0 && !isBreak(before) && !endsSentence(before)) {
    let found = -1;
    for (let i = start - 1; i >= Math.max(0, qStart - QUOTE_WIDEN_MAX); i--) {
      if (isBreak(i) || endsSentence(i)) {
        found = i + 1;
        break;
      }
      if (i === 0) found = 0;
    }
    if (found === -1) head = "…";
    else start = found;
  }

  let end = qEnd;
  let tail = "";
  if (end < doc.length && !isBreak(end) && !endsSentence(end - 1)) {
    let found = -1;
    for (let i = end; i < Math.min(doc.length, qEnd + QUOTE_WIDEN_MAX); i++) {
      if (isBreak(i)) {
        found = i;
        break;
      }
      if (endsSentence(i)) {
        found = i + 1;
        break;
      }
      if (i === doc.length - 1) found = doc.length;
    }
    if (found === -1) tail = "…";
    else end = found;
  }

  const body = doc.slice(start, end).replace(MARKER_RE, " ").replace(/\s+/g, " ").trim();
  const out = `${head}${body}${tail}`;
  return body && out.length <= max ? out : quote;
}

/**
 * Share of characters that look like real text (Hangul, Latin letters,
 * digits, common punctuation). Scanned PDFs and fonts without a Unicode map
 * produce text that fails this.
 */
export function readableRatio(text: string): number {
  const chars = text.replace(/\s+/g, "");
  if (chars.length === 0) return 0;
  const good = chars.match(/[가-힣ㄱ-ㆎ0-9A-Za-z.,:;()[\]{}<>"'%~\-–·「」『』〔〕/※○●□■◦▪①-⑳]/g)?.length ?? 0;
  return good / chars.length;
}

/** True when extracted text is long and clean enough to send to the model. */
export function looksReadable(text: string): boolean {
  const compact = text.replace(/\s+/g, "");
  return compact.length >= 40 && readableRatio(text) >= 0.6;
}

/** `s` cut to at most `max` characters, at a line or word boundary when one is close. */
export function cutAt(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const nl = head.lastIndexOf("\n");
  if (nl > max * 0.9) return head.slice(0, nl);
  const sp = head.lastIndexOf(" ");
  if (sp > max * 0.95) return head.slice(0, sp);
  return head;
}

/** File extension in lower case without the dot ("" when none). */
export function extensionOf(name: string): string {
  const clean = name.split(/[?#]/)[0].trim();
  // At least one letter: "사업계획 v2.0" has no extension, ".7z" does.
  const m = /\.([A-Za-z0-9]{1,6})$/.exec(clean);
  return m && /[A-Za-z]/.test(m[1]) ? m[1].toLowerCase() : "";
}
