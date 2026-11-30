// The upsert rule for collected notices. Pure: the collector reads the
// existing rows, calls mergeBid for each, and writes the result.
//
// - New notice → insert as collected (status api_only, so extraction runs).
// - Existing notice whose 차수 (bid_ord) and changed_at are unchanged and whose
//   attachments were already handled (status `extracted`, or `unsupported`,
//   which would fail the same way again) → keep its requirements, summary,
//   scope, keywords, extraction_meta and status; refresh everything else.
// - Otherwise (changed, or still pending / api_only / failed) → write the API
//   requirements and set status api_only, so extraction runs again. A failed
//   extraction is therefore retried while the notice is inside the collection
//   window (at most ~2 days of runs), and then left alone.
//   When this run could not read an API requirement type (lookup failed), the
//   existing API item of that type is carried over instead of being dropped.
// - Columns only other jobs fill (base_price, ratios, question_at, competition)
//   are never cleared by the collector, and stored attachments are kept when
//   this run found none.

import type { Requirement, RequirementsStatus } from "../domain/types";
import type { BidRow } from "../db/types";
import { parseRequirements, toJson } from "../db/mappers";
import { sameInstant, type BidWrite, type NormalizedBid } from "./normalize";

export type ExistingBid = Pick<
  BidRow,
  | "id"
  | "bid_ord"
  | "changed_at"
  | "requirements_status"
  | "requirements"
  | "summary"
  | "scope"
  | "keywords"
  | "extraction_meta"
  | "base_price"
  | "tech_ratio"
  | "price_ratio"
  | "question_at"
  | "competition"
  | "attachments"
>;

/** The select list for ExistingBid. */
export const EXISTING_BID_COLUMNS =
  "id,bid_ord,changed_at,requirements_status,requirements,summary,scope,keywords,extraction_meta,base_price,tech_ratio,price_ratio,question_at,competition,attachments";

/** Statuses whose extraction result is kept while the notice is unchanged. */
export const PRESERVED_STATUSES: ReadonlySet<RequirementsStatus> = new Set<RequirementsStatus>(["extracted", "unsupported"]);

export type MergeDecision = "insert" | "preserve" | "refresh";

const MAX_KEYWORDS = 12;

/** Requirement ids per API rule type, as written by normalize.ts. */
const API_IDS = { license: ["license", "license-combo"], region: ["region"] } as const;

function carriedApiRequirements(existing: ExistingBid, covered: NormalizedBid["covered"]): Requirement[] {
  const wanted: string[] = [];
  if (!covered.license) wanted.push(...API_IDS.license);
  if (!covered.region) wanted.push(...API_IDS.region);
  if (wanted.length === 0) return [];
  return parseRequirements(existing.requirements).filter((r) => r.source.kind === "api" && wanted.includes(r.id));
}

export function mergeBid(existing: ExistingBid | null, incoming: NormalizedBid): { row: BidWrite; decision: MergeDecision } {
  if (!existing) return { row: incoming.row, decision: "insert" };

  const kept = {
    base_price: existing.base_price ?? incoming.row.base_price,
    tech_ratio: existing.tech_ratio ?? incoming.row.tech_ratio,
    price_ratio: existing.price_ratio ?? incoming.row.price_ratio,
    question_at: existing.question_at ?? incoming.row.question_at,
    competition: existing.competition ?? incoming.row.competition,
    // A run that found no attachment URLs (e.g. the lookup was capped) never clears stored ones.
    attachments: isEmptyArray(incoming.row.attachments) && !isEmptyArray(existing.attachments) ? existing.attachments : incoming.row.attachments,
  };

  const unchanged = existing.bid_ord === incoming.row.bid_ord && sameInstant(existing.changed_at, incoming.row.changed_at);
  if (unchanged && PRESERVED_STATUSES.has(existing.requirements_status)) {
    return {
      decision: "preserve",
      row: {
        ...incoming.row,
        ...kept,
        requirements: existing.requirements,
        requirements_status: existing.requirements_status,
        summary: existing.summary,
        scope: existing.scope,
        keywords: existing.keywords,
        extraction_meta: existing.extraction_meta,
      },
    };
  }

  const sameOrd = existing.bid_ord === incoming.row.bid_ord;
  const carried = sameOrd ? carriedApiRequirements(existing, incoming.covered) : [];
  const requirements = [...incoming.requirements, ...carried.filter((c) => !incoming.requirements.some((r) => r.id === c.id))];
  const keywords = [...incoming.row.keywords];
  for (const k of existing.keywords ?? []) if (!keywords.includes(k)) keywords.push(k);

  return {
    decision: "refresh",
    row: {
      ...incoming.row,
      ...kept,
      requirements: toJson(requirements),
      requirements_status: "api_only",
      // Keep the previous reading on screen until extraction replaces it.
      summary: existing.summary ?? incoming.row.summary,
      scope: existing.scope?.length ? existing.scope : incoming.row.scope,
      keywords: keywords.slice(0, MAX_KEYWORDS),
      extraction_meta: existing.extraction_meta,
    },
  };
}

function isEmptyArray(v: unknown): boolean {
  return !Array.isArray(v) || v.length === 0;
}

/** Union of two id lists, existing order first. */
export function mergeLinks(existing: readonly string[] | null | undefined, add: readonly string[]): string[] {
  const out = [...(existing ?? [])];
  for (const id of add) if (id && !out.includes(id)) out.push(id);
  return out;
}
