import type { Prespec, Profile } from "./types";

// 사전규격 대조. Deterministic, like the notice match: the pre-spec's title,
// keywords, price and agency against the company profile. Nothing here guesses
// at requirements, which a pre-spec does not carry in structured form.

/** Lower-case and drop spaces, so "정보 시스템" finds "정보시스템". */
export const fold = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export type PrespecStage = "open" | "waiting" | "converted";

/** 의견 접수 중, 의견 마감 뒤 본공고 대기, 본공고로 전환됨. */
export function prespecStage(p: Prespec, now: Date): PrespecStage {
  if (p.linkedBidIds.length > 0) return "converted";
  return Date.parse(p.opinionCloseAt) >= now.getTime() ? "open" : "waiting";
}

export interface PrespecFit {
  /** 관심 키워드 found in the title or its keywords, in profile order. */
  hits: string[];
  /** Inside 희망 금액대; null when the pre-spec shows no price. */
  inRange: boolean | null;
  /** The company has a 수행 실적 with this agency. */
  sameAgency: boolean;
  /** The 제외 키워드 in the title, as the feed hides notices. */
  excludedBy?: string;
}

type FitProfile = Pick<Profile, "interests" | "excludes" | "amountMin" | "amountMax" | "records">;

export function prespecFit(p: Prespec, profile: FitProfile): PrespecFit {
  const title = fold(p.title);
  const keywords = new Set(p.keywords.map((k) => fold(k)));
  const hits: string[] = [];
  for (const raw of profile.interests) {
    const k = fold(raw);
    if (k && (keywords.has(k) || title.includes(k)) && !hits.includes(raw.trim())) hits.push(raw.trim());
  }
  const excludedBy = profile.excludes.map((x) => x.trim()).find((x) => x && title.includes(fold(x)));
  const inRange = p.estPrice === null ? null : p.estPrice >= profile.amountMin && p.estPrice <= profile.amountMax;
  const agency = fold(p.agency);
  const sameAgency = agency !== "" && profile.records.some((r) => fold(r.agency) === agency);
  return { hits, inRange, sameAgency, ...(excludedBy ? { excludedBy } : {}) };
}

/** Worth a look for this company: a 관심 키워드 or an agency it has worked for. */
export function isOurs(f: PrespecFit): boolean {
  return !f.excludedBy && (f.hits.length > 0 || f.sameAgency);
}

export type AmountBand = "all" | "range" | "lt1" | "1to5" | "gte5";

const EOK = 100_000_000;

export function inBand(p: Prespec, band: AmountBand, f: PrespecFit): boolean {
  const v = p.estPrice;
  switch (band) {
    case "all":
      return true;
    case "range":
      return f.inRange === true;
    case "lt1":
      return v !== null && v < EOK;
    case "1to5":
      return v !== null && v >= EOK && v < 5 * EOK;
    case "gte5":
      return v !== null && v >= 5 * EOK;
  }
}

export type PrespecSort = "deadline" | "fit" | "price";

export interface PrespecQuery {
  stage: PrespecStage;
  q: string;
  band: AmountBand;
  oursOnly: boolean;
  sort: PrespecSort;
}

export interface PrespecRow {
  p: Prespec;
  fit: PrespecFit;
}

const closeOf = (p: Prespec) => {
  const t = Date.parse(p.opinionCloseAt);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/** How well a pre-spec fits, for "관심순": keyword hits, then 수행 기관, then 금액대. */
const score = (f: PrespecFit) => f.hits.length * 4 + (f.sameAgency ? 2 : 0) + (f.inRange ? 1 : 0);

/**
 * The 사전규격 page list. Hidden by 제외 키워드 are left out (counted in `hidden`).
 * Deadline order: soonest 의견 마감 first while open, most recent first once closed.
 */
export function queryPrespecs(
  all: readonly Prespec[],
  profile: FitProfile,
  query: PrespecQuery,
  now: Date,
): { rows: PrespecRow[]; hidden: number; counts: Record<PrespecStage, number> } {
  const counts: Record<PrespecStage, number> = { open: 0, waiting: 0, converted: 0 };
  let hidden = 0;
  const q = fold(query.q.trim());
  const rows: PrespecRow[] = [];
  for (const p of all) {
    const fit = prespecFit(p, profile);
    if (fit.excludedBy) {
      if (prespecStage(p, now) === query.stage) hidden++;
      continue;
    }
    const stage = prespecStage(p, now);
    counts[stage]++;
    if (stage !== query.stage) continue;
    if (q && !fold(`${p.title} ${p.agency} ${p.no}`).includes(q)) continue;
    if (!inBand(p, query.band, fit)) continue;
    if (query.oursOnly && !isOurs(fit)) continue;
    rows.push({ p, fit });
  }
  const byDeadline = (a: PrespecRow, b: PrespecRow) =>
    query.stage === "open" ? closeOf(a.p) - closeOf(b.p) : closeOf(b.p) - closeOf(a.p);
  rows.sort((a, b) => {
    if (query.sort === "fit") return score(b.fit) - score(a.fit) || byDeadline(a, b);
    if (query.sort === "price") return (b.p.estPrice ?? -1) - (a.p.estPrice ?? -1) || byDeadline(a, b);
    return byDeadline(a, b);
  });
  return { rows, hidden, counts };
}

/**
 * Pre-specs for the 오늘 rail: open ones, this company's first, then the soonest
 * 의견 마감. `open` is already the open list sorted by deadline.
 */
export function railPrespecs(open: readonly Prespec[], profile: FitProfile, size: number): PrespecRow[] {
  const rows = open.map((p) => ({ p, fit: prespecFit(p, profile) })).filter((r) => !r.fit.excludedBy);
  const ours = rows.filter((r) => isOurs(r.fit));
  const rest = rows.filter((r) => !isOurs(r.fit));
  return [...ours, ...rest].slice(0, size);
}
