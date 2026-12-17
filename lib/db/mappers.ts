// Row ⇄ domain mapping. Pure (no I/O), safe on server and client.
//
// jsonb columns are validated defensively: whatever the collector or the
// extraction model wrote, the UI only ever sees well-formed domain objects.
// A malformed requirement is dropped, and one "확인필요" item takes its place,
// so a notice can never turn 참여가능 because part of it could not be read.

import { z } from "zod";
import type {
  Attachment,
  AttachmentRead,
  Bid,
  CompanySize,
  Competition,
  ContractMethod,
  Prespec,
  Profile,
  Requirement,
  RequirementsStatus,
} from "../domain/types";
import { DECLARATIONS, GENERAL_CLAUSES, regionOf } from "../domain/match";
import { cleanDistrict } from "../domain/districts";
import { readSwBusinessRequirement } from "../domain/sw-license";
import { attachmentReads } from "../domain/attachments";
import type { BidInsert, BidRow, Json, PrespecInsert, PrespecRow } from "./types";

// ---- small coercions -----------------------------------------------------------

/** A finite number from a number or numeric string, else null. */
function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** A positive amount, else null (0 means "not published" in 나라장터 data). */
function amount(v: unknown): number | null {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];

const numbers = (v: unknown): number[] =>
  Array.isArray(v) ? v.map(num).filter((x): x is number => x !== null) : [];

const isObject = (v: unknown): v is { [k: string]: unknown } => typeof v === "object" && v !== null && !Array.isArray(v);

/** Domain value → plain JSON for a jsonb column (drops undefined, like the wire format does). */
export function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json;
}

const METHODS: readonly ContractMethod[] = ["negotiation", "qualification", "other"];
const STATUSES: readonly RequirementsStatus[] = ["pending", "api_only", "extracted", "failed", "unsupported"];
const SIZES: readonly CompanySize[] = ["micro", "small", "medium", "large"];

// ---- requirements --------------------------------------------------------------

const text = z.string().trim().min(1);

const ruleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("license"), anyOf: z.array(text).min(1) }),
  z.object({ type: z.literal("licenseCheck"), codes: z.array(text).min(1), reason: text }),
  z.object({ type: z.literal("region"), allowed: z.union([z.literal("nationwide"), z.array(text).min(1)]) }),
  z.object({ type: z.literal("companySize"), allowed: z.array(z.enum(["micro", "small", "medium", "large"])).min(1) }),
  z.object({ type: z.literal("directProduction"), product: text }),
  z.object({
    type: z.literal("record"),
    keywords: z.array(text).min(1),
    minAmount: z.number().nonnegative(),
    withinYears: z.number().int().positive(),
  }),
  z.object({ type: z.literal("credit"), minGrade: text }),
  z.object({ type: z.literal("general"), clause: z.enum(GENERAL_CLAUSES) }),
  z.object({ type: z.literal("manual"), reason: text }),
]);

/**
 * The collector wrote 복수 업종 제한 as a manual item before licenseCheck
 * existed; notices that have not changed since still carry it. Read it as the
 * rule it stands for (codes from its reason), so the engine can settle it.
 */
function upgradeLegacy(r: Requirement): Requirement {
  if (r.id !== "license-combo" || r.rule.type !== "manual") return r;
  const reason = r.rule.reason;
  const listed = /업종 제한이 여러 개\(([\d,\s]+)\)/.exec(reason)?.[1];
  const codes = [...new Set((listed ?? "").split(",").map((c) => c.trim()).filter((c) => /^\d{4}$/.test(c)))];
  return codes.length >= 2 ? { ...r, rule: { type: "licenseCheck", codes, reason } } : r;
}

/** zod schema for one domain Requirement (also useful to validate model output). */
export const requirementSchema = z.object({
  id: text,
  title: text,
  rule: ruleSchema,
  source: z.object({
    kind: z.enum(["api", "attachment"]),
    label: z.string().trim(),
    quote: z.string().trim(),
  }),
});

const UNREADABLE: Requirement = {
  id: "requirements-invalid",
  title: "해석하지 못한 참가자격",
  rule: { type: "manual", reason: "참가자격 일부를 해석하지 못함. 공고문에서 확인" },
  source: { kind: "attachment", label: "첨부 문서", quote: "저장된 참가자격 중 일부 항목의 형식이 올바르지 않습니다." },
};

/**
 * Requirement[] from a jsonb value. Malformed items are dropped; if any were,
 * one manual (확인필요) item is appended. Duplicate ids get a numeric suffix.
 * A non-array value yields [] (the engine treats "no requirements" as 확인필요).
 * Older stored forms are read as the rule they state (upgradeLegacy,
 * readSwBusinessRequirement).
 */
export function parseRequirements(value: unknown): Requirement[] {
  if (!Array.isArray(value)) return [];
  const out: Requirement[] = [];
  const seen = new Map<string, number>();
  let dropped = 0;
  for (const item of value) {
    const parsed = requirementSchema.safeParse(item);
    if (!parsed.success) {
      dropped++;
      continue;
    }
    const r: Requirement = readSwBusinessRequirement(upgradeLegacy(parsed.data));
    const n = (seen.get(r.id) ?? 0) + 1;
    seen.set(r.id, n);
    out.push(n === 1 ? r : { ...r, id: `${r.id}-${n}` });
  }
  if (dropped > 0) out.push(UNREADABLE);
  return out;
}

// ---- attachments, competition ----------------------------------------------------

/** [{ name, url }] with http(s) URLs only; anything else is dropped. */
export function parseAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  const out: Attachment[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const url = str(item.url);
    if (!url || !/^https?:\/\//i.test(url)) continue;
    out.push({ name: str(item.name) ?? "첨부 파일", url });
  }
  return out;
}

/**
 * What the extraction job read of each attachment, from bids.extraction_meta
 * (`files`: [{ name, url, status, error }]). Undefined when the job has not
 * recorded any file. Files with a URL that is not http(s) keep their name only.
 */
export function parseAttachmentReads(meta: unknown): AttachmentRead[] | undefined {
  if (!isObject(meta) || !Array.isArray(meta.files)) return undefined;
  const files = meta.files.flatMap((f) => {
    if (!isObject(f)) return [];
    const url = str(f.url);
    return [{
      name: str(f.name) ?? "첨부 파일",
      url: url && /^https?:\/\//i.test(url) ? url : undefined,
      status: str(f.status),
      error: str(f.error),
    }];
  });
  return files.length ? attachmentReads(files) : undefined;
}

export function parseCompetition(value: unknown): Competition {
  if (!isObject(value)) return {};
  const c: Competition = {};
  const inc = value.incumbent;
  if (isObject(inc)) {
    const name = str(inc.name);
    const period = str(inc.period);
    const amt = num(inc.amount);
    const years = num(inc.years);
    if (name && period && amt !== null && years !== null) c.incumbent = { name, period, amount: amt, years };
  }
  const pastBidders = numbers(value.pastBidders);
  if (pastBidders.length) c.pastBidders = pastBidders;
  if (Array.isArray(value.techScores)) {
    const techScores = value.techScores.flatMap((s) => {
      if (!isObject(s)) return [];
      const winner = num(s.winner);
      const runnerUp = num(s.runnerUp);
      return winner !== null && runnerUp !== null ? [{ winner, runnerUp }] : [];
    });
    if (techScores.length) c.techScores = techScores;
  }
  const assessRates = numbers(value.assessRates);
  if (assessRates.length) c.assessRates = assessRates;
  return c;
}

// ---- bids ------------------------------------------------------------------------

export function bidFromRow(row: BidRow): Bid {
  const postedAt = row.posted_at ?? row.collected_at;
  // 나라장터 notices carry a deadline; the fallbacks only keep odd rows renderable.
  const closeAt = row.close_at ?? row.open_at ?? postedAt;
  const lowerRate = num(row.lower_rate);
  const tech = num(row.tech_ratio);
  const price = num(row.price_ratio);
  const kind = row.notice_kind ?? "";
  const amended = Boolean(row.changed_at) || /변경|정정/.test(kind);
  const demandAgency = str(row.demand_agency);
  const swReasons = swReasonsOf(row.raw);
  return {
    id: row.id,
    source: "live",
    no: row.bid_no,
    ord: row.bid_ord,
    title: row.title,
    agency: row.agency,
    demandAgency: demandAgency && demandAgency !== row.agency ? demandAgency : undefined,
    localGov: Boolean(row.local_gov),
    workType: str(row.work_type) ?? "용역",
    method: METHODS.includes(row.method) ? row.method : "other",
    contractMethodName: str(row.contract_method),
    awardMethodName: str(row.award_method),
    estPrice: amount(row.est_price),
    budget: amount(row.budget) ?? undefined,
    basePrice: amount(row.base_price) ?? undefined,
    lowerRate: lowerRate !== null && lowerRate > 0 && lowerRate <= 100 ? lowerRate : undefined,
    ratio: tech !== null && price !== null && tech + price > 0 ? { tech, price } : undefined,
    postedAt,
    questionAt: row.question_at ?? undefined,
    closeAt,
    openAt: row.open_at ?? closeAt,
    amended: amended ? { reason: str(row.change_reason) ?? "정정공고", at: row.changed_at ?? postedAt } : undefined,
    urgent: Boolean(row.urgent),
    cancelled: /취소/.test(kind) || undefined,
    noticeUrl: str(row.notice_url),
    attachments: parseAttachments(row.attachments),
    attachmentReads: parseAttachmentReads(row.extraction_meta),
    keywords: strings(row.keywords),
    summary: row.summary ?? "",
    scope: strings(row.scope),
    requirements: parseRequirements(row.requirements),
    requirementsStatus: STATUSES.includes(row.requirements_status) ? row.requirements_status : "pending",
    competition: parseCompetition(row.competition),
    ...(swReasons ? { swReasons } : {}),
  };
}

/** raw.swReasons (the collector's SW reasons), or undefined when the row has none. */
function swReasonsOf(raw: unknown): string[] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const reasons = strings((raw as { swReasons?: unknown }).swReasons);
  return reasons.length > 0 ? reasons : undefined;
}

/**
 * Domain → insertable row (e.g. to seed a database from the demo set or a
 * test). Columns the domain does not know (is_sw, raw, extraction_meta,
 * timestamps with defaults) are left to the caller or the defaults.
 */
export function bidToRow(bid: Bid): BidInsert {
  return {
    id: bid.id,
    bid_no: bid.no,
    bid_ord: bid.ord,
    title: bid.title,
    agency: bid.agency,
    demand_agency: bid.demandAgency ?? null,
    work_type: bid.workType,
    contract_method: bid.contractMethodName ?? null,
    award_method: bid.awardMethodName ?? null,
    method: bid.method,
    est_price: bid.estPrice,
    budget: bid.budget ?? null,
    base_price: bid.basePrice ?? null,
    lower_rate: bid.lowerRate ?? null,
    tech_ratio: bid.ratio?.tech ?? null,
    price_ratio: bid.ratio?.price ?? null,
    local_gov: bid.localGov,
    posted_at: bid.postedAt,
    question_at: bid.questionAt ?? null,
    close_at: bid.closeAt,
    open_at: bid.openAt,
    notice_kind: bid.cancelled ? "취소공고" : bid.amended ? "변경공고" : null,
    changed_at: bid.amended?.at ?? null,
    change_reason: bid.amended?.reason ?? null,
    urgent: Boolean(bid.urgent),
    notice_url: bid.noticeUrl ?? null,
    attachments: toJson(bid.attachments),
    keywords: bid.keywords,
    summary: bid.summary || null,
    scope: bid.scope,
    requirements: toJson(bid.requirements),
    requirements_status: bid.requirementsStatus,
    competition: Object.keys(bid.competition).length ? toJson(bid.competition) : null,
  };
}

// ---- prespecs ----------------------------------------------------------------------

export function prespecFromRow(row: PrespecRow): Prespec {
  const postedAt = row.posted_at ?? row.collected_at;
  return {
    id: row.id,
    source: "live",
    no: row.id,
    title: row.title,
    agency: row.agency,
    estPrice: amount(row.est_price),
    postedAt,
    opinionCloseAt: row.opinion_close_at ?? postedAt,
    keywords: strings(row.keywords),
    highlights: [],
    linkedBidIds: strings(row.linked_bid_ids),
    specUrls: parseAttachments(row.spec_urls),
  };
}

export function prespecToRow(p: Prespec): PrespecInsert {
  return {
    id: p.id,
    title: p.title,
    agency: p.agency,
    est_price: p.estPrice,
    posted_at: p.postedAt,
    opinion_close_at: p.opinionCloseAt,
    linked_bid_ids: p.linkedBidIds,
    spec_urls: toJson(p.specUrls),
    keywords: p.keywords,
  };
}

// ---- profiles ------------------------------------------------------------------------

/**
 * A stored profile (profiles.profile jsonb) as a safe domain Profile.
 * Missing scalars come from `fallback`; lists default to empty; malformed
 * entries are dropped. Returns null when the value is not an object.
 */
export function profileFromJson(value: unknown, fallback: Profile): Profile | null {
  if (!isObject(value)) return null;
  const v = value;
  const size = SIZES.find((s) => s === v.size) ?? fallback.size;
  const region = typeof v.region === "string" ? (regionOf(v.region) ?? "") : fallback.region;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter(isObject) : []);
  const amountMin = num(v.amountMin);
  const amountMax = num(v.amountMax);
  return {
    companyName: typeof v.companyName === "string" ? v.companyName : fallback.companyName,
    bizNo: typeof v.bizNo === "string" ? v.bizNo : fallback.bizNo,
    size,
    region,
    district: cleanDistrict(region, v.district),
    licenses: list(v.licenses).flatMap((l) => {
      const code = str(l.code);
      return code ? [{ code, name: str(l.name) ?? code }] : [];
    }),
    directProduction: list(v.directProduction).flatMap((d) => {
      const product = str(d.product);
      return product ? [{ product, validUntil: typeof d.validUntil === "string" ? d.validUntil : "" }] : [];
    }),
    creditGrade: typeof v.creditGrade === "string" ? v.creditGrade : fallback.creditGrade,
    records: list(v.records).flatMap((r, i) => {
      const title = str(r.title);
      const amt = num(r.amount);
      const year = num(r.year);
      if (!title || amt === null || year === null) return [];
      return [{ id: str(r.id) ?? `r${i + 1}`, title, agency: str(r.agency) ?? "", amount: amt, year, keywords: strings(r.keywords) }];
    }),
    interests: strings(v.interests),
    excludes: strings(v.excludes),
    amountMin: amountMin !== null && amountMin >= 0 ? amountMin : fallback.amountMin,
    amountMax: amountMax !== null && amountMax > 0 ? amountMax : fallback.amountMax,
    // Not taken from the fallback: a stored profile confirms only what its owner checked.
    declarations: DECLARATIONS.filter((d) => Array.isArray(v.declarations) && v.declarations.includes(d)),
  };
}
