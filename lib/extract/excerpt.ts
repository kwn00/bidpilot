// Fitting long attachments into the per-notice input budget. Pure: no I/O.
//
// Claude Haiku 5.5 bills a prompt over 100K input tokens at the higher rate
// (five times the base price). Korean document text runs about 1.05–1.15
// tokens per character, so the documents of one notice get MAX_INPUT_CHARS
// characters in all (prompt.ts). When they are longer:
// - allocateChars() splits the budget: short documents are sent whole, and
//   the rest is shared among the long ones (the first document, usually the
//   공고문, gets a double share).
// - excerpt() cuts a long document to its share. It keeps the start of the
//   document, then every passage around an eligibility heading or keyword,
//   then fills what is left with the text after the start. Omitted parts are
//   shown as 〔중략〕.
// Passages are kept in this order: eligibility headings, then the clauses most
// often lost to the verdict (직접생산, 실적 terms such as "최근 3년", "단일
// 계약", an amount next to 실적), then the other keywords, then weaker hints.
// `missed` tells whether a 참가자격 heading or one of those priority clauses had
// to be left out: only then does the extraction add the "문서 일부만 분석"
// manual item (merge.ts), so the verdict stays 확인필요. Ordinary keywords are
// everywhere in a long 제안요청서 (평가표, 인력 요건), so leaving one out does
// not count.

/** Shown in place of the text an excerpt leaves out. */
export const OMISSION_MARK = "〔중략〕";

/** An eligibility clause heading: the passage after it is kept at length. */
const HEADING_RE = /입찰\s*참가\s*자격|참가\s*자격|자격\s*요건|참여\s*자격|공동\s*수급|공동\s*계약/g;
/** The 참가자격 headings whose omission counts as missed (공동수급 alone does not). */
const SECTION_RE = /입찰\s*참가\s*자격|참가\s*자격|참여\s*자격|자격\s*요건/g;
/**
 * Clauses kept before the other keywords, with more context around them. On
 * stored extractions, the quotes behind 92% of 실적 items and 87% of 직접생산
 * items match one of these.
 */
const PRIORITY_RE = /직접\s*생산|최근\s*\d+\s*년|단일\s*(?:계약|건)|실적[^\n]{0,80}?\d\s*(?:억|천만|백만|만)?\s*원/g;
/**
 * Words that appear in eligibility conditions. Broad on purpose: missing one
 * costs more than sending one more passage. On stored extractions of notices
 * over 100K tokens, the quotes behind 97% of typed items, 95% of common-clause
 * items and 68% of manual items contain one of these words.
 */
const KEYWORD_RE = new RegExp(
  [
    "자격|실적|업종|면허|직접\\s*생산|중소\\s*기업|소기업|소상공인|중견\\s*기업|대기업|신용\\s*평가|신용\\s*등급|소재지|주된\\s*영업소",
    "부정당|소프트웨어\\s*사업자|입찰\\s*참가|참가\\s*제한|참여\\s*제한|제한\\s*경쟁|상호\\s*출자|확약서|이해\\s*충돌|수의\\s*계약",
    "조세\\s*포탈|결격|참여할\\s*수\\s*없|참가할\\s*수\\s*없|컨소시엄|공동\\s*이행|계약에\\s*관한\\s*법률",
  ].join("|"),
  "g",
);
/**
 * Weaker hints (also common outside eligibility clauses): their passages are
 * added after the keyword passages, and leaving one out does not count as missed.
 */
const HINT_RE = /등록|이용자|기술\s*지원|품명|물품\s*분류|인력|경력|기술자|회생|파산|하도급|인증|보유|소지/g;

/** Characters kept after a heading, and before / after a keyword. */
const HEADING_AFTER = 3_000;
const HEADING_BEFORE = 200;
const KEYWORD_BEFORE = 300;
const KEYWORD_AFTER = 600;
/** Characters kept before / after a priority clause: enough to keep the list it sits in (항목 제목, 앞 조건). */
const PRIORITY_BEFORE = 800;
const PRIORITY_AFTER = 800;
/** Share of a document's allotment always given to its start (title, 사업 개요, often the 참가자격 of a 공고문). */
const HEAD_SHARE = 0.25;
/** A range boundary moves to a line break this close, so passages start and end on whole lines. */
const SNAP = 120;

type Range = [number, number];

/**
 * Characters per document so the total fits `budget`: documents that fit an
 * even share are sent whole, the others share what is left. `weights` (default:
 * 2 for the first document, 1 for the rest) tilt the shares.
 */
export function allocateChars(lengths: readonly number[], budget: number, weights?: readonly number[]): number[] {
  const w = lengths.map((_, i) => weights?.[i] ?? (i === 0 ? 2 : 1));
  const out = lengths.map(() => 0);
  let open = lengths.map((_, i) => i);
  let left = Math.max(0, budget);
  for (;;) {
    const total = open.reduce((s, i) => s + w[i], 0);
    if (open.length === 0 || total === 0) return out;
    const fits = open.filter((i) => lengths[i] <= (left * w[i]) / total);
    if (fits.length === 0) {
      for (const i of open) out[i] = Math.floor((left * w[i]) / total);
      return out;
    }
    for (const i of fits) {
      out[i] = lengths[i];
      left -= lengths[i];
    }
    open = open.filter((i) => !fits.includes(i));
  }
}

function snapStart(text: string, at: number): number {
  const s = Math.max(0, at);
  const nl = text.lastIndexOf("\n", s);
  return nl >= 0 && s - nl <= SNAP ? nl + 1 : s;
}

function snapEnd(text: string, at: number): number {
  const e = Math.min(text.length, at);
  const nl = text.indexOf("\n", e);
  return nl >= 0 && nl - e <= SNAP ? nl : e;
}

function size(ranges: readonly Range[]): number {
  return ranges.reduce((s, [a, b]) => s + (b - a), 0);
}

/** `ranges` plus `r`, sorted and merged. */
function add(ranges: readonly Range[], r: Range): Range[] {
  const all = [...ranges, r].sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const [a, b] of all) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Text added by including `r` (characters not yet covered). */
function extra(ranges: readonly Range[], r: Range): number {
  return size(add(ranges, r)) - size(ranges);
}

export interface Excerpt {
  text: string;
  /** True when the text is shorter than the document. */
  cut: boolean;
  /** True when a passage with an eligibility heading or keyword was left out. */
  missed: boolean;
}

/**
 * `text` cut to about `max` characters, keeping the passages that matter for
 * eligibility (see the top of this file). Omission marks are not counted in `max`.
 */
export function excerpt(text: string, max: number): Excerpt {
  if (text.length <= max) return { text, cut: false, missed: false };
  if (max <= 0) return { text: "", cut: true, missed: hasKeyword(text) };

  let ranges: Range[] = [[0, snapEnd(text, Math.floor(max * HEAD_SHARE))]];
  if (size(ranges) > max) ranges = [[0, Math.floor(max * HEAD_SHARE)]];

  const windows: Range[] = [];
  /** Passages that count as missed when left out (see the top of this file). */
  const hits: Range[] = [];
  for (const m of text.matchAll(HEADING_RE)) {
    windows.push([snapStart(text, m.index - HEADING_BEFORE), snapEnd(text, m.index + HEADING_AFTER)]);
  }
  for (const m of text.matchAll(SECTION_RE)) hits.push([m.index, m.index + m[0].length]);
  const headings = windows.length;
  for (const m of text.matchAll(PRIORITY_RE)) {
    windows.push([snapStart(text, m.index - PRIORITY_BEFORE), snapEnd(text, m.index + m[0].length + PRIORITY_AFTER)]);
    hits.push([m.index, m.index + m[0].length]);
  }
  for (const m of text.matchAll(KEYWORD_RE)) {
    windows.push([snapStart(text, m.index - KEYWORD_BEFORE), snapEnd(text, m.index + m[0].length + KEYWORD_AFTER)]);
  }
  for (const m of text.matchAll(HINT_RE)) windows.push([snapStart(text, m.index - KEYWORD_BEFORE), snapEnd(text, m.index + m[0].length + KEYWORD_AFTER)]);

  windows.forEach((w, i) => {
    const cost = extra(ranges, w);
    if (cost === 0) return;
    if (size(ranges) + cost <= max) {
      ranges = add(ranges, w);
      return;
    }
    // A heading passage that does not fit whole: keep what fits of its start.
    const room = max - size(ranges);
    if (i < headings && room > KEYWORD_BEFORE + KEYWORD_AFTER) {
      const part: Range = [w[0], snapEnd(text, w[0] + room)];
      if (size(ranges) + extra(ranges, part) <= max) ranges = add(ranges, part);
    }
  });

  // Fill what is left with the text that follows each kept passage, the start first.
  let room = max - size(ranges);
  const gaps: Range[] = ranges.map(([, b], i) => [b, i + 1 < ranges.length ? ranges[i + 1][0] : text.length]);
  for (const [a, b] of gaps) {
    if (room <= 0) break;
    let end = a + Math.min(room, b - a);
    // Stop at the last whole line that fits.
    if (end < b) {
      const nl = text.lastIndexOf("\n", end);
      if (nl > a) end = nl;
    }
    if (end <= a) continue;
    ranges = add(ranges, [a, end]);
    room -= end - a;
  }

  const missed = hits.some(([a, b]) => !ranges.some(([x, y]) => x <= a && b <= y));
  const parts: string[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) parts.push(OMISSION_MARK);
    parts.push(text.slice(a, b).trim());
    at = b;
  }
  if (at < text.length) parts.push(OMISSION_MARK);
  return { text: parts.filter(Boolean).join("\n"), cut: true, missed };
}

function hasKeyword(text: string): boolean {
  return new RegExp(KEYWORD_RE.source).test(text) || new RegExp(HEADING_RE.source).test(text);
}
