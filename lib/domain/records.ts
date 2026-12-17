// 수행 실적 (record) requirements against the profile's 수행 실적.
//
// What the attachment reader stores for a record requirement is a list of
// keywords, a minimum amount and a period. Two things it leaves out are read
// from the requirement's own quote, so stored results need no re-extraction:
// - "N건 이상": how many qualifying records are needed (the rule alone checks one)
// - "합산": whether the amount is the sum of several records, not a single one
//
// The keywords mix the 분야 a record must be in (재해복구, 홈페이지, 데이터) with the
// kind of work (구축, 유지관리). A record that shares only the kind of work, such as
// a 데이터 포털 구축 for a 재해복구시스템 구축 requirement, is not counted as similar:
// it stays 확인필요 instead of passing.
//
// The quote is also read to see how narrow the field is. The keyword 민원 in
// "무인민원발급기 유지보수" means kiosks, not any 민원 system, so a record must name
// 무인민원발급기 itself. A rule with only kinds of work (유지관리) passes on any
// record only when the quote asks for 정보시스템·소프트웨어 work in general.

import type { WorkRecord } from "./types";
import { formatWon } from "./format";

export interface RecordRule {
  keywords: string[];
  minAmount: number;
  withinYears: number;
}

export interface RecordCheck {
  status: "pass" | "unknown";
  note: string;
}

const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** Words for the kind of work rather than the field. */
const WORK = new Set(["구축", "개발", "운영", "고도화", "기능개선", "유지관리", "유지보수", "시스템구축", "개선", "용역", "사업", "납품", "설치", "수행"]);

/** Spellings of one term, compared after squash. The first is the canonical one. */
const SYNONYMS: readonly string[][] = [
  ["유지관리", "유지보수"],
  ["홈페이지", "웹사이트", "누리집"],
  ["인공지능", "ai"],
  ["교육", "이러닝", "e러닝"],
  ["시스템구축", "구축"],
];

function variants(term: string): string[] {
  const t = squash(term);
  const group = SYNONYMS.find((g) => g.includes(t));
  return group ? [...group] : [t];
}

/** A Korean term anywhere in the title; a Latin one (AI) only as a word of its own. */
function inTitle(title: string, v: string): boolean {
  if (v.length < 2) return false;
  if (!/^[a-z0-9]+$/.test(v)) return title.includes(v);
  return new RegExp(`(^|[^a-z0-9])${v}([^a-z0-9]|$)`).test(title);
}

/** Whether a record is about `term`: one of its keywords, or its title, names it. */
function mentions(record: WorkRecord, term: string): boolean {
  const vs = variants(term);
  const keys = record.keywords.map(squash);
  const title = squash(record.title);
  return vs.some((v) => keys.includes(v) || inTitle(title, v));
}

/** How many records the quote asks for ("3건 이상"), or 1. */
export function requiredCount(quote: string): number {
  const m = quote.replace(/\s+/g, "").match(/(\d{1,2})건이상/);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 20 ? n : 1;
}

/** Whether the quote lets several records add up to the amount ("합산 금액 기준"). */
export function allowsSum(quote: string): boolean {
  const q = quote.replace(/\s+/g, "");
  if (!q.includes("합산")) return false;
  return !/합산(?:은|는|이|하여)?(?:불가|불인정|인정(?:하지|되지|불가|안)|제외|안됨|않음)/.test(q);
}

type Fit = "full" | "loose" | "workOnly" | "fieldOnly" | "none";

/** Endings that leave a field as broad as it was: 전산시스템 is still 전산. */
const SUFFIXES = ["시스템", "분야", "관련", "사업", "용역", "실적", "서비스", "솔루션", "사이트", "행정", ...WORK];
const PARTICLES = /(?:으로|의|및|등|을|를|과|와|이|가|에|은|는|로|도)$/;

function trimEnding(word: string): string {
  let w = word.replace(PARTICLES, "");
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of SUFFIXES) {
      if (w.length > s.length && w.endsWith(s)) {
        w = w.slice(0, -s.length).replace(PARTICLES, "");
        changed = true;
      }
    }
  }
  return w;
}

/**
 * The narrower words the quote uses for a field keyword: 무인민원발급기 for 민원.
 * Empty when the quote uses the keyword on its own somewhere, or not at all.
 */
function narrowerWords(term: string, quote: string): string[] {
  const vs = variants(term);
  const words = quote.toLowerCase().split(/[^가-힣a-z0-9]+/).filter(Boolean);
  const found = words.filter((w) => vs.some((v) => w.includes(v))).map(trimEnding);
  if (found.length === 0 || found.some((w) => vs.includes(w))) return [];
  return [...new Set(found)];
}

/** Work asked for on 정보시스템·소프트웨어 in general, with nothing narrower in front. */
const GENERAL_OBJECT = /(?:^|[^가-힣a-z0-9])(?:정보시스템|소프트웨어|전산시스템|정보화시스템|sw)/;

/** Fields that mean SW work in general; the quote decides how broad they are. */
const GENERAL_FIELDS = new Set(["정보화", "정보시스템", "전산", "전산시스템", "소프트웨어", "sw"]);

/** A quote that lists alternatives ("LMS 또는 웹 정보시스템", "정보계, 데이터 허브"). */
const ALTERNATIVES = /또는|혹은|,|，|\/|ㆍ|·/;

const inQuote = (term: string, quote: string) => {
  const q = squash(quote);
  return variants(term).some((v) => q.includes(v));
};

interface Fitted {
  r: WorkRecord;
  f: Fit;
  /** For loose: what the quote names that the record doesn't. */
  narrower?: string;
}

function fit(record: WorkRecord, fields: string[], works: string[], quote: string): Fitted {
  const work = works.length === 0 || works.some((k) => mentions(record, k));
  const matchedFields = fields.filter((k) => mentions(record, k));
  const field = fields.length === 0 || matchedFields.length > 0;
  if (field && work) {
    if (fields.length === 0) {
      return GENERAL_OBJECT.test(quote.toLowerCase()) ? { r: record, f: "full" } : { r: record, f: "loose" };
    }
    // Several fields named together ("의료 분야 데이터 플랫폼") must all match,
    // unless the quote lists them as alternatives.
    const missing = fields.filter((k) => !matchedFields.includes(k) && inQuote(k, quote));
    if (missing.length > 0 && !ALTERNATIVES.test(quote)) return { r: record, f: "loose", narrower: missing.join(", ") };
    // Fields the quote never names were read from elsewhere in the notice (or
    // guessed); the quote alone can't confirm them.
    const quoted = matchedFields.filter((k) => inQuote(k, quote));
    if (quoted.length === 0) {
      return GENERAL_OBJECT.test(quote.toLowerCase()) ? { r: record, f: "full" } : { r: record, f: "loose" };
    }
    let narrower: string | undefined;
    for (const k of quoted) {
      const words = narrowerWords(k, quote);
      if (words.length === 0 || words.some((w) => mentions(record, w))) return { r: record, f: "full" };
      narrower ??= words[0];
    }
    return { r: record, f: "loose", narrower };
  }
  // A record that shares nothing the rule names is not similar at all.
  if (field && fields.length > 0) return { r: record, f: "fieldOnly" };
  if (work && works.length > 0) return { r: record, f: "workOnly" };
  return { r: record, f: "none" };
}

const largest = (list: WorkRecord[]) =>
  list.reduce<WorkRecord | undefined>((m, r) => (!m || r.amount > m.amount ? r : m), undefined);
const total = (list: WorkRecord[]) => list.reduce((s, r) => s + r.amount, 0);

/**
 * pass only when the profile shows the records the quote asks for; anything
 * short of that is 확인필요 (a record requirement never fails: the profile may
 * simply not list every record).
 */
export function checkRecords(rule: RecordRule, quote: string, records: readonly WorkRecord[], year: number): RecordCheck {
  const pass = (note: string): RecordCheck => ({ status: "pass", note });
  const unknown = (note: string): RecordCheck => ({ status: "unknown", note });
  if (records.length === 0) return unknown("프로필에 수행 실적이 없어 판단할 수 없음");

  const terms = [...new Set(rule.keywords.map((k) => k.trim()).filter(Boolean))];
  const works = terms.filter((k) => WORK.has(squash(k)));
  // 정보화·전산 add nothing a quote about 정보시스템 work in general doesn't say;
  // GENERAL_OBJECT reads that from the quote instead.
  const fields = terms.filter((k) => !WORK.has(squash(k)) && !GENERAL_FIELDS.has(squash(k)));
  const recent = records.filter((r) => year - r.year <= rule.withinYears);
  const fits = recent.map((r) => fit(r, fields, works, quote));
  const matching = fits.filter((x) => x.f === "full").map((x) => x.r);
  // A record completed exactly `withinYears` ago may or may not count:
  // the profile stores only the year, so such records never pass on their own.
  const inside = (list: WorkRecord[]) => list.filter((r) => year - r.year < rule.withinYears);

  const need = requiredCount(quote);
  const sum = need === 1 && rule.minAmount > 0 && allowsSum(quote);
  const qualifying = matching.filter((r) => r.amount >= rule.minAmount);
  const basis = rule.minAmount > 0 ? `기준(${formatWon(rule.minAmount)}) 이상` : "기준 충족";

  if (need > 1) {
    const ok = inside(qualifying);
    if (ok.length >= need) {
      const top = largest(ok)!;
      return pass(`기준에 맞는 실적 ${ok.length}건(필요 ${need}건). 가장 큰 실적은 '${top.title}'(${formatWon(top.amount)})`);
    }
    if (qualifying.length >= need) {
      return unknown(`기준에 맞는 실적 ${need}건 중 일부가 기간 경계에 있음. 완료 월 확인`);
    }
    if (qualifying.length > 0) {
      return unknown(`기준에 맞는 실적이 ${need}건 필요한데 프로필에서 ${qualifying.length}건 찾음. 실적 인정 범위를 공고문에서 확인`);
    }
  } else {
    const top = largest(inside(qualifying));
    if (top) return pass(`'${top.title}'(${formatWon(top.amount)}) 실적이 ${basis}`);
    if (sum) {
      const recentSum = inside(matching);
      if (recentSum.length > 1 && total(recentSum) >= rule.minAmount) {
        return pass(`유사 실적 ${recentSum.length}건 합산 ${formatWon(total(recentSum))}, ${basis}(공고문의 합산 기준)`);
      }
    }
    const edge = largest(qualifying);
    if (edge) return unknown(`'${edge.title}'(${edge.year}년) 실적이 기간 경계에 있음. 완료 월 확인`);
  }

  // Records that meet the amount and period but may be another kind of 유사 실적.
  const loose = fits.filter((x) => x.f === "loose");
  const looseTop = loose
    .filter((x) => x.r.amount >= rule.minAmount && year - x.r.year < rule.withinYears)
    .sort((a, b) => b.r.amount - a.r.amount)[0];
  if (looseTop && (need === 1 || matching.length === 0)) {
    const scope = looseTop.narrower ? `공고가 정한 분야(${looseTop.narrower})` : "공고가 정한 유사 실적 범위";
    return unknown(`'${looseTop.r.title}'(${formatWon(looseTop.r.amount)}) 실적이 금액·기간은 맞지만 ${scope}에 드는지 공고문에서 확인`);
  }

  const topMatching = largest(matching);
  if (topMatching) {
    if (!sum) {
      return unknown(
        `유사 실적(최대 ${formatWon(topMatching.amount)})이 기준(${formatWon(rule.minAmount)})에 못 미침. 합산 인정 여부를 공고문에서 확인`,
      );
    }
    if (total(matching) >= rule.minAmount) {
      return unknown("유사 실적을 합산하면 기준을 넘지만 일부가 기간 경계에 있음. 완료 월 확인");
    }
    return unknown(`유사 실적 합산(${formatWon(total(matching))})이 기준(${formatWon(rule.minAmount)})에 못 미침`);
  }

  const anyLoose = loose.sort((a, b) => b.r.amount - a.r.amount)[0];
  if (anyLoose) {
    const scope = anyLoose.narrower ? `공고가 정한 분야(${anyLoose.narrower})` : "공고가 정한 유사 실적 범위";
    return unknown(`'${anyLoose.r.title}' 실적이 ${scope}에 드는지, 금액·기간 기준에 맞는지 공고문에서 확인`);
  }

  const partial = fits.find((x) => x.f === "workOnly" || x.f === "fieldOnly");
  if (partial) {
    const what = partial.f === "workOnly" ? `분야(${fields.join(", ")})가` : `사업 유형(${works.join(", ")})이`;
    return unknown(`'${partial.r.title}' 실적은 ${what} 달라 유사 실적으로 인정되는지 공고문에서 확인`);
  }
  return unknown(`최근 ${rule.withinYears}년 유사 실적을 찾지 못함. 실적 인정 범위를 공고문에서 확인`);
}
