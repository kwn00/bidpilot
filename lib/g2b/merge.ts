// The upsert rule for collected notices. Pure: the collector reads the
// existing rows, calls mergeBid for each, and writes the result.
//
// - New notice → insert as collected (status api_only, so extraction runs).
// - The notice "changed" when its 차수 (bid_ord) or changed_at moved, or when
//   this run looked up an API requirement type (면허제한 / 참가가능지역) for it
//   and the rules differ from the stored API items of that type.
// - Unchanged notice whose extraction already ended (`extracted`; `unsupported`,
//   which would fail the same way again; `failed`, which the extraction job
//   retries itself after a backoff, up to 3 attempts, lib/extract/job.ts; its
//   extraction_meta keeps the counts and next_retry_at) → keep its requirements,
//   summary, scope, keywords, extraction_meta and status; refresh everything
//   else. A `failed` or `unsupported` notice that gained attachments it did not
//   have is not preserved: the new files may be readable.
// - Otherwise (changed, or still pending / api_only) → write the API
//   requirements and set status api_only, so extraction runs (again).
//   When this run did not look up an API requirement type for the notice (the
//   lookup failed, was capped or skipped), the existing API item of that type is
//   carried over instead of being dropped. For the region, a stored
//   참가가능지역정보 item also wins over this run's fallback from the list's
//   참가제한지역명; a stored list-derived item never wins over the current list.
// - raw.licenseLimit / raw.region (what the lookups returned) are kept from the
//   stored row while this run did not look the notice up, so a notice looked up
//   once is not taken for "never looked up" on the next run (collect.ts).
// - updated_at moves only when the notice changed or gained attachments. The
//   extraction job writes only if updated_at is still what it read, so a
//   collector pass that found nothing new never voids a paid extraction.
// - is_sw stays true for a stored SW notice while this run could not read its
//   면허제한 (the 1468 signal may be the only one).
// - Columns only other jobs fill (base_price, question_at, competition) are
//   never cleared by the collector, and stored attachments are kept when this
//   run found none.
// - The 배점 (tech_ratio / price_ratio) come from the list: this run's pair wins
//   when the notice has one, else the stored pair is kept.

import type { Requirement, RequirementRule, RequirementsStatus } from "../domain/types";
import type { BidRow, Json } from "../db/types";
import { parseAttachments, parseRequirements, toJson } from "../db/mappers";
import { REGION_LOOKUP_LABEL, sameInstant, type BidWrite, type NormalizedBid } from "./normalize";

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
  | "updated_at"
  | "is_sw"
> & {
  /** raw.licenseLimit: the stored 면허제한 rows, null when no run has read them yet. */
  license_rows?: Json | null;
  /** raw.region: the stored 참가가능지역 rows, null when no run has looked them up yet. */
  region_rows?: Json | null;
};

/** The select list for ExistingBid (license_rows / region_rows are JSON paths, so `raw` itself is never read). */
export const EXISTING_BID_COLUMNS =
  "id,bid_ord,changed_at,requirements_status,requirements,summary,scope,keywords,extraction_meta,base_price,tech_ratio,price_ratio,question_at,competition,attachments,updated_at,is_sw,license_rows:raw->licenseLimit,region_rows:raw->region";

/** Statuses whose extraction result is kept while the notice is unchanged. */
export const PRESERVED_STATUSES: ReadonlySet<RequirementsStatus> = new Set<RequirementsStatus>(["extracted", "unsupported", "failed"]);

export type MergeDecision = "insert" | "preserve" | "refresh";

const MAX_KEYWORDS = 12;

/** Requirement ids per API rule type, as written by normalize.ts. */
const API_IDS = { license: ["license", "license-combo"], region: ["region"] } as const;

/**
 * The API requirements to write on a refresh: this run's, with the stored API
 * items of each type it did not look up carried over.
 * - 면허제한 not looked up: the stored license items (this run has none).
 * - 지역 not looked up: a stored 참가가능지역정보 item replaces this run's fallback
 *   from 참가제한지역명; a stored list-derived item is kept only when the list
 *   has none now.
 */
function apiRequirementsForRefresh(existing: ExistingBid, incoming: NormalizedBid): Requirement[] {
  const stored = parseRequirements(existing.requirements).filter((r) => r.source.kind === "api");
  const out = [...incoming.requirements];
  const carry = (r: Requirement) => {
    const i = out.findIndex((x) => x.id === r.id);
    if (i === -1) out.push(r);
  };
  if (!incoming.covered.license) for (const r of stored.filter((x) => (API_IDS.license as readonly string[]).includes(x.id))) carry(r);
  if (!incoming.covered.region) {
    const lookedUp = stored.find((x) => x.id === "region" && x.source.label === REGION_LOOKUP_LABEL);
    if (lookedUp) {
      const i = out.findIndex((x) => x.id === "region");
      if (i === -1) out.push(lookedUp);
      else out[i] = lookedUp;
    } else {
      for (const r of stored.filter((x) => x.id === "region")) carry(r);
    }
  }
  return out;
}

/** raw from this run, with the stored lookup rows of the types this run did not look up. */
function mergedRaw(existing: ExistingBid, incoming: NormalizedBid): Json {
  const raw = incoming.row.raw;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  return {
    ...raw,
    ...(incoming.covered.license ? {} : { licenseLimit: existing.license_rows ?? null }),
    ...(incoming.covered.region ? {} : { region: existing.region_rows ?? null }),
  };
}

/** A rule in a form that ignores list order and wording (manual items compare by id only). */
function ruleKey(rule: RequirementRule): string {
  switch (rule.type) {
    case "license":
      return `license:${[...rule.anyOf].sort().join(",")}`;
    case "licenseCheck":
      return `licenseCheck:${[...rule.codes].sort().join(",")}`;
    case "region":
      return `region:${rule.allowed === "nationwide" ? "nationwide" : [...rule.allowed].sort().join(",")}`;
    case "manual":
      return "manual";
    default:
      return JSON.stringify(rule);
  }
}

/** True when this run looked up an API requirement type and its rules differ from the stored ones. */
export function apiRequirementsChanged(existing: Pick<ExistingBid, "requirements">, incoming: NormalizedBid): boolean {
  const ids: string[] = [...(incoming.covered.license ? API_IDS.license : []), ...(incoming.covered.region ? API_IDS.region : [])];
  if (ids.length === 0) return false;
  const key = (list: readonly Requirement[]) =>
    list
      .filter((r) => r.source.kind === "api" && ids.includes(r.id))
      .map((r) => `${r.id}=${ruleKey(r.rule)}`)
      .sort()
      .join("|");
  return key(parseRequirements(existing.requirements)) !== key(incoming.requirements);
}

/** True when `incoming` lists an attachment that `existing` has neither by URL nor by name. */
export function hasNewAttachments(existing: unknown, incoming: unknown): boolean {
  const before = parseAttachments(existing);
  return parseAttachments(incoming).some((a) => !before.some((b) => b.url === a.url || b.name === a.name));
}

export function mergeBid(existing: ExistingBid | null, incoming: NormalizedBid): { row: BidWrite; decision: MergeDecision } {
  if (!existing) return { row: incoming.row, decision: "insert" };

  const sameOrd = existing.bid_ord === incoming.row.bid_ord;
  const changed = !sameOrd || !sameInstant(existing.changed_at, incoming.row.changed_at) || apiRequirementsChanged(existing, incoming);
  const newFiles = hasNewAttachments(existing.attachments, incoming.row.attachments);
  const touched = changed || newFiles;

  // normalize.ts sets both ratios or neither; take them as a pair so a split never mixes.
  const ratioFrom = incoming.row.tech_ratio !== null && incoming.row.price_ratio !== null ? incoming.row : existing;

  const kept = {
    base_price: existing.base_price ?? incoming.row.base_price,
    tech_ratio: ratioFrom.tech_ratio,
    price_ratio: ratioFrom.price_ratio,
    question_at: existing.question_at ?? incoming.row.question_at,
    competition: existing.competition ?? incoming.row.competition,
    // A run that found no attachment URLs (e.g. the lookup was capped) never clears stored ones.
    attachments: isEmptyArray(incoming.row.attachments) && !isEmptyArray(existing.attachments) ? existing.attachments : incoming.row.attachments,
    // The 1468 signal is unknown while 면허제한 was not read; do not demote a stored SW notice.
    is_sw: incoming.row.is_sw || (!incoming.covered.license && existing.is_sw === true),
    updated_at: touched ? incoming.row.updated_at : (existing.updated_at ?? incoming.row.updated_at),
    raw: mergedRaw(existing, incoming),
  };

  const status = existing.requirements_status;
  const retryForNewFiles = newFiles && (status === "failed" || status === "unsupported");
  if (!changed && !retryForNewFiles && PRESERVED_STATUSES.has(status)) {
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

  const requirements = sameOrd ? apiRequirementsForRefresh(existing, incoming) : incoming.requirements;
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
