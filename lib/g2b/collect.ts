import "server-only";

// One collection run: 나라장터 용역 notices and 사전규격 → Supabase.
//
// Steps (each recorded as a collection_runs row, job = "collect"):
//   bids-registered     공고 목록, inqryDiv=1 (등록일시), last 48 h
//   bids-changed        공고 목록, inqryDiv=3 (변경일시), last 48 h
//   prespecs-registered 사전규격 목록, inqryDiv=1
//   prespecs-changed    사전규격 목록, inqryDiv=3
// Shared lookups (not separate rows): 면허제한정보 and 참가가능지역정보 by
// date range (72 h, so rows registered a little before 게시 are included),
// per-notice fallbacks for notices the range did not cover, and (v1.3 only)
// the 첨부파일 operation for new notices without attachment URLs.
//
// Order, so that a slow API never loses the notice list:
//   1. both notice lists (required)
//   2. first write: every SW notice, and every notice already stored, as the
//      lists describe them (stored API requirement items are carried over)
//   3. optional lookups (면허 / 지역 ranges, per-notice fallbacks, 첨부), each
//      started only inside the soft budget (`budgetMs`, default 200 s)
//   4. second write with what the lookups found (stored rows are read again
//      first, so an extraction that finished meanwhile is merged, not lost)
//   5. 사전규격, links, 기초금액 of open 적격심사 notices (base-price.ts),
//      attachments added later to open notices without any (late-attachments.ts),
//      and once per KST day prune_closed_raw(90)
// Every API request also stops at the hard deadline (`deadlineMs`, default
// 240 s): none is sent after it and one in flight is aborted, so the run rows
// are closed well before the 300 s function limit. Rows a killed run left
// "running" are closed as errors by the next run (lib/jobs/runs.ts).
//
// Which notices are written: SW ones (normalize.ts classifySw), every notice
// already in the database, and every new 차수 of a 공고번호 already in the
// database (a 변경 or 취소 of a stored notice), whatever this run could
// classify; a 1468 licence can be the only SW signal, and it is unknown while
// 면허제한 is not read. A new 차수 of a stored SW notice stays SW while its
// 면허제한 was not read, and always when it is a 취소공고 (it may list no 업종).
//
// Concurrent runs: a run skips when another collect run started in the last
// RECENT_RUN_MINUTES; with 0004 the 'running' row insert also fails (23505,
// collection_runs_one_running_idx) when another run is in progress, and the
// run then skips without leaving a row.
//
// Warnings (status "warning", the scheduled route fails the execution):
//   - no registered notice at all over weekday business hours
//   - notices fetched but none could be read (field names do not match)
//   - registered notices read but none kept over weekday business hours (SW
//     classification never matches)
//
// Budget per run, at numOfRows 999 (spec.ts PAGE_SIZE), per operation:
//   공고 목록       2 tracks × ⌈~1,500 / 999⌉ ≈ 4 requests
//   면허제한 (range) ~6,000–9,000 rows of every 업무구분 ≈ 7–10
//   지역 (range)    ~3,000–5,000 rows ≈ 4–6
//   per-notice      ≤ PER_NOTICE_LOOKUP_CAP (40) per operation: new SW notices first,
//                   then stored open notices never looked up and new 차수 of stored
//                   공고번호, then notices whose title does not rule SW out (면허제한 only)
//   첨부 (v1.3)     ≤ 40, only for notices without URLs
//   사전규격        2 tracks × 1 ≈ 2
//   기초금액        ≤ BASE_PRICE_LOOKUP_CAP (30), open 적격심사 SW notices without one
//   늦은 첨부       ≤ LATE_ATTACHMENT_LOOKUP_CAP (60) on the 용역 list operation
// ≈ 65 per operation per run at most; 4 runs a day ≤ 260 per operation, far
// below 1,000 per operation per day. If the API only takes 100 rows per page,
// a range call is capped at ELIGIBILITY_MAX_PAGES (60): ≤ 100 per operation
// per run, ≤ 400 per day. Each request may be retried twice on transient errors.

import { adminConfigured, createAdminClient, type AdminClient } from "../supabase/admin";
import type { Attachment } from "../domain/types";
import { isoLocal, kstParts } from "../domain/format";
import { parseRequirements } from "../db/mappers";
import type { CollectionRunUpdate } from "../db/types";
import { isMissingFunction, isMissingRelation, isUniqueViolation, logOnce } from "../jobs/pg";
import { expireStaleRuns, updateRun } from "../jobs/runs";
import { createG2bClient, type G2bClient, type QueryParams } from "./client";
import { G2bDeadlineError, G2bError, G2bKeyError, G2bQuotaError, redactSecret, type G2bItem } from "./envelope";
import { mergeBid, mergeLinks, EXISTING_BID_COLUMNS, type ExistingBid, type MergeDecision } from "./merge";
import {
  attachmentsFromRows,
  field,
  groupByNotice,
  noticeKey,
  normalizeBid,
  parseKst,
  REGION_LOOKUP_LABEL,
  type BidWrite,
  type NoticeFacts,
  type NormalizedBid,
} from "./normalize";
import { fillBasePrices, type BasePriceMode } from "./base-price";
import { fillLateAttachments, type LateAttachmentMode } from "./late-attachments";
import { normalizePrespec, type NormalizedPrespec, type PrespecWrite } from "./prespec";
import {
  ATTACHMENT_FIELDS,
  ATTACHMENT_OP_VARIANTS,
  ATTACHMENT_PARAMS,
  BID_FIELDS,
  BID_SERVICE,
  INQRY_DIV,
  OPS,
  PER_NOTICE_LOOKUP_CAP,
  PRESPEC_SERVICE,
  RANGE_INQRY_DIV,
  type ServiceSpec,
} from "./spec";
import { businessMinutesBetween, DEFAULT_LOOKBACK_HOURS, trackWindows, windowParams, type QueryWindow, type Track } from "./window";

export interface CollectOptions {
  now?: Date;
  /** Lookback in hours (default 48). Longer ranges are split into API-sized windows. */
  hours?: number;
  /** Run even if another collect run started in the last RECENT_RUN_MINUTES. */
  force?: boolean;
  /** Fetch and normalize only: no database reads or writes. */
  dryRun?: boolean;
  /** After this many ms, optional steps (lookups, fallbacks, 첨부, 사전규격, links) are not started. Default 200 s. */
  budgetMs?: number;
  /** After this many ms no API request is sent and one in flight is aborted. Default 240 s. */
  deadlineMs?: number;
  includePrespecs?: boolean;
  /** Injected for tests and scripts. */
  client?: G2bClient;
  db?: AdminClient;
  log?: (line: string) => void;
}

export type StepStatus = "ok" | "warning" | "error" | "skipped";

export interface StepSummary {
  name: string;
  status: StepStatus;
  /** "YYYYMMDDHHMM~YYYYMMDDHHMM" per window, KST. */
  windows: string[];
  fetched: number;
  kept: number;
  upserted: number;
  inserted: number;
  preserved: number;
  truncated: boolean;
  error?: string;
  warnings: string[];
}

export type LookupMode = "range" | "range+per-notice" | "per-notice" | "failed" | "skipped";

export interface CollectSummary {
  /**
   * warning: the notice lists answered but look wrong (no notice registered over
   * weekday business hours). The scheduled route fails the execution for it.
   */
  status: "ok" | "partial" | "warning" | "error" | "skipped";
  reason?: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  variants: { bids: string | null; prespecs: string | null };
  steps: StepSummary[];
  lookups: { license: LookupMode; region: LookupMode; attachments: LookupMode; basePrice: BasePriceMode; lateAttachments: LateAttachmentMode };
  /** Notices whose 기초금액 this run stored (base-price.ts). */
  basePricesFilled: number;
  /** Stored notices without attachments that have some now and were queued for extraction (late-attachments.ts). */
  lateAttachmentsFound: number;
  linkedPrespecs: number;
  /** Rows prune_closed_raw() cleared, or null when it did not run in this run. */
  pruned: number | null;
  requests: { total: number; byOperation: { [operation: string]: number } };
  /** A few normalized rows, in dry runs only. */
  sample?: { id: string; title: string; agency: string; method: string; localGov: boolean; requirements: unknown; attachments: number }[];
}

/** A collect run that started this recently (and has not failed) makes a new one skip. */
export const RECENT_RUN_MINUTES = 20;
/** Extra lookback for the 면허제한 / 지역 ranges, so rows registered before 게시 are included. */
export const ELIGIBILITY_MARGIN_HOURS = 24;
export const ELIGIBILITY_MAX_PAGES = 60;
export const DEFAULT_BUDGET_MS = 200_000;
export const DEFAULT_DEADLINE_MS = 240_000;
/** A registered track with no rows over at least this much weekday business time is a warning. */
export const ZERO_NOTICE_MIN_BUSINESS_MINUTES = 180;
export const ZERO_NOTICE_WARNING = "평일인데 등록 공고가 0건: API 조건 확인 필요";
/** Rows came back but none had a readable 공고번호 and 공고명: the field names do not match. */
export const UNREADABLE_NOTICES_WARNING = "받은 공고를 하나도 읽지 못함(공고번호·공고명 없음): 응답 필드 확인 필요";
/** Registered notices were read but none was SW (or stored) over weekday business hours. */
export const NO_SW_NOTICE_WARNING = "평일인데 SW 공고가 0건: 분류 조건 확인 필요";
/** Why a run skipped because another one is in progress (the 'running' row insert hit 23505). */
export const RUN_IN_PROGRESS_REASON = "다른 수집 작업이 실행 중이라 건너뜀";
/** prune_closed_raw(p_days): raw payloads of notices closed longer ago than this are cleared. */
export const PRUNE_AFTER_DAYS = 90;
/** The first collect run at or after this KST hour prunes, once per KST day. */
export const PRUNE_FROM_KST_HOUR = 7;
const DB_CHUNK = 100;

const errorText = (err: unknown, secret: string): string =>
  redactSecret(err instanceof Error ? err.message : String(err), secret).slice(0, 500);

const windowLabel = (w: Pick<QueryWindow, "bgn" | "end">) => `${w.bgn}~${w.end}`;

function newStep(name: string, windows: QueryWindow[]): StepSummary {
  return { name, status: "ok", windows: windows.map(windowLabel), fetched: 0, kept: 0, upserted: 0, inserted: 0, preserved: 0, truncated: false, warnings: [] };
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function mapLimit<T, R>(list: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

/** The client with every request bounded by `deadline` (epoch ms), also for injected clients. */
function withDeadline(client: G2bClient, deadline: number): G2bClient {
  return {
    list(service, operation, params, options) {
      if (Date.now() >= deadline) return Promise.reject(new G2bDeadlineError());
      return client.list(service, operation, params, { ...options, deadline: Math.min(deadline, options?.deadline ?? Number.POSITIVE_INFINITY) });
    },
    variantOf: (service) => client.variantOf(service),
    stats: () => client.stats(),
  };
}

/** Errors after which no further per-notice request of the same kind is worth sending in this run. */
const stopsLookups = (err: unknown) => err instanceof G2bQuotaError || err instanceof G2bKeyError || err instanceof G2bDeadlineError;

// ---- API lookups -----------------------------------------------------------------------

interface ListFetch {
  items: G2bItem[];
  truncated: boolean;
  error: unknown;
}

async function fetchWindows(client: G2bClient, service: ServiceSpec, operation: string, windows: QueryWindow[], maxPages?: number): Promise<ListFetch> {
  const items: G2bItem[] = [];
  let truncated = false;
  try {
    for (const w of windows) {
      const r = await client.list(service, operation, windowParams(w), { maxPages });
      items.push(...r.items);
      truncated ||= r.truncated;
    }
    return { items, truncated, error: null };
  } catch (err) {
    return { items, truncated: true, error: err };
  }
}

interface Lookup {
  /** Rows per notice key. */
  rows: Map<string, G2bItem[]>;
  /** Keys whose rows are complete ("no rows" = none exist). */
  covered: Set<string>;
  mode: LookupMode;
  warning?: string;
}

const emptyLookup = (): Lookup => ({ rows: new Map(), covered: new Set(), mode: "skipped" });

/** True for a notice posted inside [from, to]: a range of rows registered in [from − margin, to] covers it. */
function postedWithin(item: G2bItem, from: Date, to: Date): boolean {
  const iso = parseKst(field(item, BID_FIELDS.postedAt));
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && t >= from.getTime() && t <= to.getTime();
}

/**
 * 면허제한 or 지역 rows for the notices in `items` from one date-range query:
 * covers notices posted inside the notice window (and any notice it has rows for).
 */
async function eligibilityLookup(
  client: G2bClient,
  operation: string,
  rangeWindows: QueryWindow[],
  noticeWindow: { from: Date; to: Date },
  items: G2bItem[],
  log: (line: string) => void,
  secret: string,
): Promise<Lookup> {
  const rows = new Map<string, G2bItem[]>();
  const covered = new Set<string>();
  let mode: LookupMode = "range";
  let warning: string | undefined;
  const range = await fetchWindows(client, BID_SERVICE, operation, rangeWindows, ELIGIBILITY_MAX_PAGES);
  if (range.error) {
    mode = "failed";
    warning = `${operation} 기간 조회 실패: ${errorText(range.error, secret)}`;
    log(`[collect] ${warning}`);
  } else {
    for (const [k, list] of groupByNotice(range.items)) rows.set(k, list);
    if (range.truncated) {
      warning = `${operation} 기간 조회가 페이지 상한에서 잘림`;
    } else {
      for (const item of items) {
        const k = noticeKey(item);
        if (k && postedWithin(item, noticeWindow.from, noticeWindow.to)) covered.add(k);
      }
    }
    // Rows found for a notice are complete for that notice even outside the window.
    for (const k of rows.keys()) covered.add(k);
  }
  return { rows, covered, mode, warning };
}

/**
 * Per-notice lookups for up to PER_NOTICE_LOOKUP_CAP of `keys` (in order) not
 * covered yet. Stops on a quota, key or deadline error, or when `stop()` says so.
 */
async function perNoticeLookup(
  client: G2bClient,
  operation: string,
  keys: string[],
  lookup: Lookup,
  secret: string,
  stopEarly: () => boolean,
): Promise<void> {
  const todo = keys.filter((k) => !lookup.covered.has(k)).slice(0, PER_NOTICE_LOOKUP_CAP);
  if (todo.length === 0) return;
  let stop = false;
  let failures = 0;
  let tried = 0;
  await mapLimit(todo, 4, async (k) => {
    if (stop || stopEarly()) return;
    tried++;
    const [no, ord] = splitKey(k);
    try {
      const r = await client.list(BID_SERVICE, operation, { inqryDiv: INQRY_DIV.byNumber, bidNtceNo: no, bidNtceOrd: ord }, { maxPages: 2 });
      const mine = r.items.filter((it) => noticeKey(it) === k);
      if (mine.length) lookup.rows.set(k, mine);
      lookup.covered.add(k);
    } catch (err) {
      failures++;
      if (stopsLookups(err)) stop = true;
      lookup.warning ??= `${operation} 개별 조회 실패: ${errorText(err, secret)}`;
    }
  });
  if (tried === 0) return;
  lookup.mode = lookup.mode === "range" ? "range+per-notice" : "per-notice";
  if (failures === tried) lookup.mode = "failed";
}

function splitKey(key: string): [string, string] {
  const i = key.lastIndexOf("-");
  return [key.slice(0, i), key.slice(i + 1)];
}

/** Ids in order, first occurrence kept. */
function uniqueIds(...lists: NormalizedBid[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const n of list) {
      if (seen.has(n.row.id)) continue;
      seen.add(n.row.id);
      out.push(n.row.id);
    }
  }
  return out;
}

// ---- database -------------------------------------------------------------------------

async function recentRun(db: AdminClient): Promise<boolean> {
  const since = new Date(Date.now() - RECENT_RUN_MINUTES * 60_000).toISOString();
  const { data, error } = await db
    .from("collection_runs")
    .select("id")
    .eq("job", "collect")
    .gte("started_at", since)
    .in("status", ["running", "ok"])
    .limit(1);
  if (error) throw new Error(`collection_runs 조회 실패: ${error.message}`);
  return (data?.length ?? 0) > 0;
}

/** Another collect run has a 'running' row for this track (0004 collection_runs_one_running_idx). */
class RunInProgressError extends Error {}

async function startRun(db: AdminClient | null, step: StepSummary, from: Date, to: Date): Promise<number | null> {
  if (!db) return null;
  const { data, error } = await db
    .from("collection_runs")
    .insert({ job: "collect", track: step.name, window_from: from.toISOString(), window_to: to.toISOString(), status: "running" })
    .select("id")
    .single();
  if (error) {
    if (isUniqueViolation(error)) throw new RunInProgressError(step.name);
    throw new Error(`collection_runs 기록 실패: ${error.message}`);
  }
  return data.id;
}

/** Remove a run row this run inserted but will not use (it skips), so the skip leaves no trace. */
async function discardRun(db: AdminClient, id: number, log: (line: string) => void): Promise<void> {
  const { error } = await db.from("collection_runs").delete().eq("id", id);
  if (error) log(`[collect] could not remove run row ${id}: ${error.message}`);
}

async function finishRun(db: AdminClient | null, id: number | null, step: StepSummary, log: (line: string) => void): Promise<void> {
  if (!db || id === null) return;
  const note = step.error ?? (step.warnings.length ? `경고: ${step.warnings.join(" / ")}` : null);
  const update: CollectionRunUpdate = {
    finished_at: new Date().toISOString(),
    fetched: step.fetched,
    kept: step.kept,
    upserted: step.upserted,
    status: step.status === "error" ? "error" : step.status === "warning" ? "warning" : "ok",
    error: note ? note.slice(0, 1000) : null,
  };
  await updateRun(db, id, update, log);
}

async function readExistingBids(db: AdminClient, ids: string[]): Promise<Map<string, ExistingBid>> {
  const out = new Map<string, ExistingBid>();
  for (const part of chunks(ids, DB_CHUNK)) {
    const { data, error } = await db.from("bids").select(EXISTING_BID_COLUMNS).in("id", part);
    if (error) throw new Error(`bids 조회 실패: ${error.message}`);
    for (const row of (data ?? []) as unknown as ExistingBid[]) out.set(row.id, row);
  }
  return out;
}

async function upsertBids(db: AdminClient, rows: BidWrite[]): Promise<number> {
  let n = 0;
  for (const part of chunks(rows, DB_CHUNK)) {
    const { error } = await db.from("bids").upsert(part, { onConflict: "id" });
    if (error) throw new Error(`bids 저장 실패: ${error.message}`);
    n += part.length;
  }
  return n;
}

async function readPrespecLinks(db: AdminClient, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const part of chunks(ids, DB_CHUNK)) {
    const { data, error } = await db.from("prespecs").select("id,linked_bid_ids").in("id", part);
    if (error) throw new Error(`prespecs 조회 실패: ${error.message}`);
    for (const row of data ?? []) out.set(row.id, row.linked_bid_ids ?? []);
  }
  return out;
}

async function upsertPrespecs(db: AdminClient, rows: PrespecWrite[]): Promise<number> {
  let n = 0;
  for (const part of chunks(rows, DB_CHUNK)) {
    const { error } = await db.from("prespecs").upsert(part, { onConflict: "id" });
    if (error) throw new Error(`prespecs 저장 실패: ${error.message}`);
    n += part.length;
  }
  return n;
}

/** 공고번호 with at least one stored 차수 → whether any stored 차수 of it is SW. */
async function readStoredNumbers(db: AdminClient, nos: string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const part of chunks(nos, DB_CHUNK)) {
    const { data, error } = await db.from("bids").select("id,bid_no,is_sw").in("bid_no", part);
    if (error) throw new Error(`bids 조회 실패: ${error.message}`);
    for (const row of data ?? []) out.set(row.bid_no, (out.get(row.bid_no) ?? false) || row.is_sw === true);
  }
  return out;
}

/** bid ids by bid_no, latest 차수 last (for prespec → notice links). */
async function bidIdsByNo(db: AdminClient, nos: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const part of chunks(nos, DB_CHUNK)) {
    const { data, error } = await db.from("bids").select("id,bid_no,bid_ord").in("bid_no", part);
    if (error) throw new Error(`bids 조회 실패: ${error.message}`);
    for (const row of (data ?? []).sort((a, b) => a.bid_ord.localeCompare(b.bid_ord))) {
      out.set(row.bid_no, [...(out.get(row.bid_no) ?? []), row.id]);
    }
  }
  return out;
}

/**
 * prune_closed_raw(PRUNE_AFTER_DAYS), at most once per KST day: the first run
 * at or after PRUNE_FROM_KST_HOUR claims (job "prune-raw", the KST date) in
 * job_claims. Returns the rows cleared, or null when it did not run. Never
 * throws; a database without 0004 is logged once.
 */
export async function pruneOncePerDay(db: AdminClient, now: Date, log: (line: string) => void): Promise<number | null> {
  if (kstParts(now).hours < PRUNE_FROM_KST_HOUR) return null;
  const hint = "apply supabase/migrations/0004_feed_jobs_limits.sql";
  try {
    const claim = await db
      .from("job_claims")
      .upsert({ job: "prune-raw", execution_id: isoLocal(now), schedule_name: null }, { onConflict: "job,execution_id", ignoreDuplicates: true })
      .select("job");
    if (claim.error) {
      if (isMissingRelation(claim.error)) logOnce("prune-claims-missing", `[collect] prune skipped: job_claims not found (${hint})`, log);
      else log(`[collect] prune skipped: ${claim.error.message}`);
      return null;
    }
    if (!claim.data || claim.data.length === 0) return null; // already done today
    const { data, error } = await db.rpc("prune_closed_raw", { p_days: PRUNE_AFTER_DAYS });
    if (error) {
      if (isMissingFunction(error)) logOnce("prune-function-missing", `[collect] prune skipped: prune_closed_raw() not found (${hint})`, log);
      else log(`[collect] prune_closed_raw failed: ${error.message}`);
      return null;
    }
    const n = typeof data === "number" ? data : 0;
    log(`[collect] prune_closed_raw(${PRUNE_AFTER_DAYS}): ${n} row(s) cleared`);
    return n;
  } catch (err) {
    log(`[collect] prune failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

// ---- the run ---------------------------------------------------------------------------

/** De-duplicate by id, keeping the item with the latest 변경일시. */
function dedupe(list: NormalizedBid[]): NormalizedBid[] {
  const byId = new Map<string, NormalizedBid>();
  for (const n of list) {
    const prev = byId.get(n.row.id);
    if (!prev || (n.row.changed_at ?? "") >= (prev.row.changed_at ?? "")) byId.set(n.row.id, n);
  }
  return [...byId.values()];
}

/** No run has read this stored notice's 면허제한 yet (raw.licenseLimit is null). */
const licenseUnread = (e: ExistingBid | undefined) => e !== undefined && e.license_rows === null;
/**
 * No run has looked up this stored notice's 참가가능지역 yet: raw.region is null and it has
 * no 참가가능지역정보 item (a region item taken from the list's 참가제한지역명 is only a fallback).
 */
const regionUnread = (e: ExistingBid | undefined) =>
  e !== undefined &&
  (e.region_rows ?? null) === null &&
  !parseRequirements(e.requirements).some((r) => r.id === "region" && r.source.kind === "api" && r.source.label === REGION_LOOKUP_LABEL);

export async function runCollect(options: CollectOptions = {}): Promise<CollectSummary> {
  const startedMs = Date.now();
  const now = options.now ?? new Date();
  const hours = options.hours ?? DEFAULT_LOOKBACK_HOURS;
  const log = options.log ?? ((line: string) => console.log(line));
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const deadline = startedMs + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const overBudget = () => Date.now() - startedMs > budgetMs || Date.now() >= deadline;
  const dryRun = Boolean(options.dryRun);
  const secret = process.env.DATA_GO_KR_SERVICE_KEY ?? "";

  if (!options.client && !secret.trim()) throw new Error("DATA_GO_KR_SERVICE_KEY가 설정되지 않았습니다");
  const db = dryRun ? null : (options.db ?? (adminConfigured() ? createAdminClient() : null));
  if (!dryRun && !db) throw new Error("NEXT_PUBLIC_SUPABASE_URL과 SUPABASE_SECRET_KEY가 설정되지 않았습니다");
  const client = withDeadline(options.client ?? createG2bClient({ serviceKey: secret, log }), deadline);

  const base = {
    dryRun,
    startedAt: new Date(startedMs).toISOString(),
    variants: { bids: null as string | null, prespecs: null as string | null },
    lookups: { license: "skipped" as LookupMode, region: "skipped" as LookupMode, attachments: "skipped" as LookupMode, basePrice: "skipped" as BasePriceMode, lateAttachments: "skipped" as LateAttachmentMode },
    basePricesFilled: 0,
    lateAttachmentsFound: 0,
    linkedPrespecs: 0,
    pruned: null as number | null,
  };
  const finish = (status: CollectSummary["status"], steps: StepSummary[], extra: Partial<CollectSummary> = {}): CollectSummary => ({
    ...base,
    status,
    steps,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    variants: { bids: client.variantOf(BID_SERVICE), prespecs: client.variantOf(PRESPEC_SERVICE) },
    requests: (() => {
      const s = client.stats();
      return { total: s.requests, byOperation: s.byOperation };
    })(),
    ...extra,
  });

  if (db) await expireStaleRuns(db, "collect", log);
  if (db && !options.force && (await recentRun(db))) {
    log(`[collect] skipped: another collect run started in the last ${RECENT_RUN_MINUTES} minutes`);
    return finish("skipped", [], { reason: `최근 ${RECENT_RUN_MINUTES}분 안에 시작한 수집이 있어 건너뜀` });
  }

  const tracks: Track[] = ["registered", "changed"];
  const windows: { [K in Track]: QueryWindow[] } = {
    registered: trackWindows("registered", now, hours),
    changed: trackWindows("changed", now, hours),
  };
  const noticeWindow = { from: windows.registered[0].from, to: windows.registered[windows.registered.length - 1].to };
  const rangeWindows = trackWindows("registered", now, hours + ELIGIBILITY_MARGIN_HOURS).map((w) => ({ ...w, inqryDiv: RANGE_INQRY_DIV }));

  const steps: { [K in Track]: StepSummary } = {
    registered: newStep("bids-registered", windows.registered),
    changed: newStep("bids-changed", windows.changed),
  };
  // Run rows still "running" are closed as errors if anything below throws.
  const open = new Map<number, StepSummary>();
  const begin = async (step: StepSummary, from: Date, to: Date) => {
    const id = await startRun(db, step, from, to);
    if (id !== null) open.set(id, step);
    return id;
  };
  const end = async (id: number | null, step: StepSummary) => {
    if (id !== null) open.delete(id);
    await finishRun(db, id, step, log);
  };

  const runIds: { [K in Track]: number | null } = { registered: null, changed: null };
  try {
    try {
      for (const t of tracks) runIds[t] = await begin(steps[t], noticeWindow.from, noticeWindow.to);
    } catch (err) {
      if (!(err instanceof RunInProgressError) || !db) throw err;
      // Another run inserted its 'running' row since the check above: leave no row of our own.
      for (const id of open.keys()) await discardRun(db, id, log);
      open.clear();
      log(`[collect] skipped: another collect run is in progress (its ${err.message} row is running)`);
      return finish("skipped", [], { reason: RUN_IN_PROGRESS_REASON });
    }

    // 1. 공고 목록, both tracks (required; bounded by the deadline only).
    const lists: { [K in Track]: ListFetch } = {
      registered: await fetchWindows(client, BID_SERVICE, OPS.bidListServc, windows.registered),
      changed: { items: [], truncated: false, error: null },
    };
    lists.changed = await fetchWindows(client, BID_SERVICE, OPS.bidListServc, windows.changed);
    for (const t of tracks) {
      steps[t].fetched = lists[t].items.length;
      steps[t].truncated = lists[t].truncated;
      if (lists[t].error) {
        steps[t].status = "error";
        steps[t].error = errorText(lists[t].error, secret);
        log(`[collect] ${steps[t].name}: ${steps[t].error}`);
      }
    }
    // Hundreds of 용역 notices are registered every business day: none at all means the query is wrong.
    if (steps.registered.status === "ok" && lists.registered.items.length === 0) {
      const minutes = businessMinutesBetween(noticeWindow.from, noticeWindow.to);
      if (minutes >= ZERO_NOTICE_MIN_BUSINESS_MINUTES) {
        steps.registered.status = "warning";
        steps.registered.warnings.push(ZERO_NOTICE_WARNING);
        log(`[collect] bids-registered: ${ZERO_NOTICE_WARNING} (${Math.round(minutes / 60)} business hours in the window)`);
      }
    }
    const allItems = [...lists.registered.items, ...lists.changed.items];

    let license = emptyLookup();
    let region = emptyLookup();
    const factsFor = (key: string, extra?: Attachment[]): NoticeFacts => ({
      licenseRows: license.rows.get(key),
      licenseCovered: license.covered.has(key),
      regionRows: region.rows.get(key),
      regionCovered: region.covered.has(key),
      extraAttachments: extra,
    });
    // updated_at is the wall-clock time of each write, so the second write of a notice
    // never carries the same updated_at as the first (lib/extract/job.ts writes conditionally on it).
    const normalizeAll = (items: G2bItem[], extras?: Map<string, Attachment[]>) => {
      const writtenAt = new Date();
      return dedupe(
        items
          .map((it) => {
            const k = noticeKey(it);
            return k ? normalizeBid(it, factsFor(k, extras?.get(k)), writtenAt) : null;
          })
          .filter((n): n is NormalizedBid => n !== null),
      );
    };

    // Notices fetched but none readable (no 공고번호 / 공고명): a field name or the response shape is wrong.
    const readable: { [K in Track]: number } = { registered: normalizeAll(lists.registered.items).length, changed: normalizeAll(lists.changed.items).length };
    for (const t of tracks) {
      if (steps[t].status !== "ok" || lists[t].items.length === 0 || readable[t] > 0) continue;
      steps[t].status = "warning";
      steps[t].warnings.push(UNREADABLE_NOTICES_WARNING);
      log(`[collect] ${steps[t].name}: ${UNREADABLE_NOTICES_WARNING} (${lists[t].items.length} rows)`);
    }

    // 2. Stored rows for every listed notice, and the first write: the lists as they are.
    const listed = normalizeAll(allItems);
    const existing = db ? await readExistingBids(db, listed.map((n) => n.row.id)) : new Map<string, ExistingBid>();
    const isStored = (id: string) => existing.has(id);
    // 공고번호 of the notices not SW by their list item: a new 차수 (변경 / 취소) of a stored
    // notice is kept even when this run cannot tell that it is SW (1468 not read).
    const unclassifiedNos = [...new Set(listed.filter((n) => !n.sw.isSw).map((n) => n.row.bid_no))];
    const storedNos = db && unclassifiedNos.length ? await readStoredNumbers(db, unclassifiedNos) : new Map<string, boolean>();
    const keep = (n: NormalizedBid) => n.sw.isSw || isStored(n.row.id) || storedNos.has(n.row.bid_no);
    /**
     * A new 차수 of a stored SW notice stays SW while its 면허제한 is unknown, and as a 취소
     * (it may list no 업종). Only what the notice itself lacks is inherited: a stored 차수
     * whose own 면허제한 was read once (raw.licenseLimit not null) keeps its own is_sw
     * while this run does not read it (merge.ts), instead of taking another 차수'.
     */
    const inheritSw = (n: NormalizedBid): NormalizedBid => {
      if (n.row.is_sw || storedNos.get(n.row.bid_no) !== true) return n;
      const cancelled = /취소/.test(n.row.notice_kind ?? "");
      const ownLicenseRead = (existing.get(n.row.id)?.license_rows ?? null) !== null;
      return cancelled || (!n.covered.license && !ownLicenseRead) ? { ...n, row: { ...n.row, is_sw: true } } : n;
    };
    const isNewOrd = (n: NormalizedBid) => !isStored(n.row.id) && storedNos.has(n.row.bid_no);

    if (db) {
      // Nothing was looked up yet (covered is false for both types): stored API items and
      // raw lookup rows are carried over, and a list-derived region (참가제한지역명) does not
      // count as a change against a stored 참가가능지역 item (merge.ts).
      const first = listed.filter(keep).map(inheritSw);
      try {
        if (first.length) await upsertBids(db, first.map((n) => mergeBid(existing.get(n.row.id) ?? null, n).row));
      } catch (err) {
        const w = `목록 1차 저장 실패: ${errorText(err, secret)}`;
        log(`[collect] ${w}`);
        for (const t of tracks) steps[t].warnings.push(w);
      }
    }

    // 3. 면허제한 and 참가가능지역, shared by both tracks (optional).
    if (allItems.length > 0) {
      if (overBudget()) {
        for (const t of tracks) steps[t].warnings.push("시간 예산을 넘어 면허제한·참가지역 조회를 건너뜀");
      } else {
        license = await eligibilityLookup(client, OPS.bidLicenseLimit, rangeWindows, noticeWindow, allItems, log, secret);
        if (!overBudget()) region = await eligibilityLookup(client, OPS.bidRegion, rangeWindows, noticeWindow, allItems, log, secret);
      }
    }

    // Per-notice fallbacks for what the ranges missed, most urgent first within each group:
    //   new SW notices, then stored open notices never looked up together with (면허제한
    //   only) new 차수 of stored 공고번호, then (면허제한 only) new notices whose title does
    //   not rule SW out, since 1468 alone makes them SW.
    const byUrgency = (a: NormalizedBid, b: NormalizedBid) => (a.row.close_at ?? "9").localeCompare(b.row.close_at ?? "9");
    const stillOpen = (n: NormalizedBid) => !n.row.close_at || Date.parse(n.row.close_at) > now.getTime();
    const urgent = (list: NormalizedBid[]) => [...list].sort(byUrgency);
    if (allItems.length > 0 && !overBudget()) {
      const ranged = normalizeAll(allItems);
      const newSw = ranged.filter((n) => n.sw.isSw && !isStored(n.row.id));
      const storedOpen = ranged.filter((n) => isStored(n.row.id) && stillOpen(n));
      // New 차수 of a stored 공고번호 that are not SW by their list item: 1468 decides is_sw.
      const newOrdOpen = ranged.filter((n) => !n.sw.isSw && isNewOrd(n) && stillOpen(n));
      const maybeSw = ranged.filter((n) => !n.sw.isSw && !isStored(n.row.id) && !isNewOrd(n) && n.sw.ambiguous && stillOpen(n));
      const licenseKeys = uniqueIds(urgent(newSw), urgent([...storedOpen.filter((n) => licenseUnread(existing.get(n.row.id))), ...newOrdOpen]), urgent(maybeSw));
      await perNoticeLookup(client, OPS.bidLicenseLimit, licenseKeys, license, secret, overBudget);
      if (!overBudget()) {
        const afterLicense = normalizeAll(allItems); // some "maybe" notices are SW now
        const regionKeys = uniqueIds(
          urgent(afterLicense.filter((n) => n.sw.isSw && !isStored(n.row.id))),
          urgent(storedOpen.filter((n) => regionUnread(existing.get(n.row.id)))),
        );
        await perNoticeLookup(client, OPS.bidRegion, regionKeys, region, secret, overBudget);
      }
    }

    // 4. 첨부파일 (v1.3 only): kept notices whose list item has no attachment URLs.
    const extras = new Map<string, Attachment[]>();
    const attachmentMode = await (async (): Promise<LookupMode> => {
      const variant = client.variantOf(BID_SERVICE);
      if (!variant || !ATTACHMENT_OP_VARIANTS.includes(variant)) return "skipped";
      const missing = normalizeAll(allItems)
        .filter(keep)
        .filter((n) => isEmptyJsonArray(n.row.attachments) && (!isStored(n.row.id) || isEmptyJsonArray(existing.get(n.row.id)?.attachments)))
        .sort(byUrgency)
        .slice(0, PER_NOTICE_LOOKUP_CAP);
      if (missing.length === 0 || overBudget()) return "skipped";
      let ok = 0;
      let stop = false;
      await mapLimit(missing, 4, async (n) => {
        if (stop || overBudget()) return;
        try {
          const params: QueryParams = { ...ATTACHMENT_PARAMS, inqryDiv: INQRY_DIV.byNumber, bidNtceNo: n.row.bid_no, bidNtceOrd: n.row.bid_ord };
          const r = await client.list(BID_SERVICE, OPS.bidAttachments, params, { maxPages: 2 });
          // Rows of this 차수; rows that do not say which 차수 count for every 차수.
          const mine = r.items.filter((it) => !field(it, ATTACHMENT_FIELDS.ord) || noticeKey(it, ATTACHMENT_FIELDS.no, ATTACHMENT_FIELDS.ord) === n.row.id);
          const files = attachmentsFromRows(mine, ATTACHMENT_FIELDS.name, ATTACHMENT_FIELDS.url);
          if (files.length) extras.set(n.row.id, files);
          ok++;
        } catch (err) {
          if (stopsLookups(err) || (err instanceof G2bError && err.kind === "noService")) stop = true;
        }
      });
      return ok > 0 ? "per-notice" : "failed";
    })();

    base.lookups = { ...base.lookups, license: license.mode, region: region.mode, attachments: attachmentMode };
    for (const t of tracks) {
      for (const w of [license.warning, region.warning]) if (w) steps[t].warnings.push(w);
    }

    // 5. Normalize again with everything looked up, merge with the stored rows as they are now, write per track.
    const written = new Set<string>();
    const sample: NonNullable<CollectSummary["sample"]> = [];
    const allKept: NormalizedBid[] = [];
    for (const t of tracks) {
      const step = steps[t];
      if (lists[t].error && lists[t].items.length === 0) {
        await end(runIds[t], step);
        continue;
      }
      try {
        const keptHere = normalizeAll(lists[t].items, extras).filter(keep).map(inheritSw);
        step.kept = keptHere.length;
        // Registered notices read, none kept over weekday business hours: SW classification never matches.
        if (t === "registered" && step.status === "ok" && step.kept === 0 && readable.registered > 0) {
          const minutes = businessMinutesBetween(noticeWindow.from, noticeWindow.to);
          if (minutes >= ZERO_NOTICE_MIN_BUSINESS_MINUTES) {
            step.status = "warning";
            step.warnings.push(NO_SW_NOTICE_WARNING);
            log(`[collect] bids-registered: ${NO_SW_NOTICE_WARNING} (${readable.registered} notices read, ${Math.round(minutes / 60)} business hours in the window)`);
          }
        }
        allKept.push(...keptHere);
        const todo = keptHere.filter((n) => !written.has(n.row.id));
        // Read again: the first write, or an extraction that finished meanwhile, changed these rows.
        const current = db && todo.length ? await readExistingBids(db, todo.map((n) => n.row.id)) : new Map<string, ExistingBid>();
        const merged: { row: BidWrite; decision: MergeDecision }[] = todo.map((n) => mergeBid(current.get(n.row.id) ?? null, n));
        step.inserted = todo.filter((n) => !isStored(n.row.id)).length;
        step.preserved = merged.filter((m) => m.decision === "preserve").length;
        if (db) step.upserted = await upsertBids(db, merged.map((m) => m.row));
        for (const m of merged) written.add(m.row.id);
        if (dryRun) {
          for (const m of merged.slice(0, Math.max(0, 5 - sample.length))) {
            sample.push({
              id: m.row.id,
              title: m.row.title,
              agency: m.row.agency,
              method: m.row.method,
              localGov: m.row.local_gov,
              requirements: m.row.requirements,
              attachments: Array.isArray(m.row.attachments) ? m.row.attachments.length : 0,
            });
          }
        }
      } catch (err) {
        step.status = "error";
        step.error = errorText(err, secret);
        log(`[collect] ${step.name}: ${step.error}`);
      }
      await end(runIds[t], step);
    }

    // 6. 사전규격.
    const allSteps: StepSummary[] = [steps.registered, steps.changed];
    const keptPrespecs: NormalizedPrespec[] = [];
    if (options.includePrespecs !== false) {
      const prespecWritten = new Set<string>();
      for (const t of tracks) {
        const step = newStep(`prespecs-${t}`, windows[t]);
        allSteps.push(step);
        if (overBudget()) {
          step.status = "skipped";
          step.warnings.push("시간 예산을 넘어 건너뜀");
          continue;
        }
        let runId: number | null;
        try {
          runId = await begin(step, noticeWindow.from, noticeWindow.to);
        } catch (err) {
          if (!(err instanceof RunInProgressError)) throw err;
          step.status = "skipped";
          step.warnings.push("다른 수집 작업이 같은 단계를 실행 중이라 건너뜀");
          log(`[collect] ${step.name}: skipped, another collect run is in this step`);
          continue;
        }
        const fetched = await fetchWindows(client, PRESPEC_SERVICE, OPS.prespecListServc, windows[t]);
        step.fetched = fetched.items.length;
        step.truncated = fetched.truncated;
        try {
          if (fetched.error) throw fetched.error;
          const byId = new Map<string, NormalizedPrespec>();
          for (const it of fetched.items) {
            const p = normalizePrespec(it);
            if (p && p.isSw) byId.set(p.row.id, p);
          }
          const list = [...byId.values()];
          step.kept = list.length;
          keptPrespecs.push(...list);
          const todo = list.filter((p) => !prespecWritten.has(p.row.id));
          if (db && todo.length) {
            const links = await readPrespecLinks(db, todo.map((p) => p.row.id));
            step.inserted = todo.filter((p) => !links.has(p.row.id)).length;
            const rows = todo.map((p) => ({ ...p.row, linked_bid_ids: mergeLinks(links.get(p.row.id), p.row.linked_bid_ids) }));
            step.upserted = await upsertPrespecs(db, rows);
          }
          for (const p of todo) prespecWritten.add(p.row.id);
        } catch (err) {
          step.status = "error";
          step.error = errorText(err, secret);
          log(`[collect] ${step.name}: ${step.error}`);
        }
        await end(runId, step);
      }
    }

    // 7. Links between 사전규격 and 공고 (bfSpecRgstNo on the notice, bidNtceNoList on the 사전규격).
    let linked = 0;
    if (db && !overBudget()) {
      try {
        linked = await linkPrespecs(db, allKept, keptPrespecs);
      } catch (err) {
        log(`[collect] prespec links: ${errorText(err, secret)}`);
      }
    }

    // 8. 기초금액 of open 적격심사 notices that have none yet (base-price.ts).
    if (db && !overBudget()) {
      const bp = await fillBasePrices({ db, client, now, secret, stopEarly: overBudget, log });
      base.lookups = { ...base.lookups, basePrice: bp.mode };
      base.basePricesFilled = bp.filled;
    }

    // 9. Attachments added to older open notices that had none (late-attachments.ts).
    if (db && !overBudget()) {
      const late = await fillLateAttachments({ db, client, now, secret, listed: new Set(listed.map((n) => n.row.id)), stopEarly: overBudget, log });
      base.lookups = { ...base.lookups, lateAttachments: late.mode };
      base.lateAttachmentsFound = late.found;
    }

    // 10. Retention, once per KST day.
    if (db && Date.now() < deadline) base.pruned = await pruneOncePerDay(db, now, log);

    const bidSteps = [steps.registered, steps.changed];
    const anyError = allSteps.some((s) => s.status === "error");
    const allBidsFailed = bidSteps.every((s) => s.status === "error");
    const anyWarning = bidSteps.some((s) => s.status === "warning");
    const status: CollectSummary["status"] = allBidsFailed ? "error" : anyWarning ? "warning" : anyError ? "partial" : "ok";
    const summary = finish(status, allSteps, { linkedPrespecs: linked, ...(dryRun ? { sample } : {}) });
    log(`[collect] ${describeSummary(summary)}`);
    return summary;
  } catch (err) {
    const message = errorText(err, secret);
    for (const [id, step] of open) {
      step.status = "error";
      step.error = message;
      await finishRun(db, id, step, log);
    }
    throw err;
  }
}

function isEmptyJsonArray(v: unknown): boolean {
  return !Array.isArray(v) || v.length === 0;
}

async function linkPrespecs(db: AdminClient, bids: NormalizedBid[], prespecs: NormalizedPrespec[]): Promise<number> {
  const add = new Map<string, string[]>();
  const push = (prespecId: string, bidId: string) => add.set(prespecId, mergeLinks(add.get(prespecId), [bidId]));
  for (const b of bids) if (b.prespecNo) push(b.prespecNo, b.row.id);
  const nos = [...new Set(prespecs.flatMap((p) => p.bidNos))];
  if (nos.length) {
    const ids = await bidIdsByNo(db, nos);
    for (const p of prespecs) for (const no of p.bidNos) for (const id of ids.get(no) ?? []) push(p.row.id, id);
  }
  if (add.size === 0) return 0;
  const current = await readPrespecLinks(db, [...add.keys()]);
  let updated = 0;
  for (const [id, more] of add) {
    if (!current.has(id)) continue; // 사전규격 not stored (not SW, or older than we collect)
    const before = current.get(id) ?? [];
    const after = mergeLinks(before, more);
    if (after.length === before.length) continue;
    const { error } = await db.from("prespecs").update({ linked_bid_ids: after }).eq("id", id);
    if (error) throw new Error(`prespecs 갱신 실패: ${error.message}`);
    updated++;
  }
  return updated;
}

/** One line for logs: counts per step, lookups, requests. Never includes the key. */
export function describeSummary(s: CollectSummary): string {
  if (s.status === "skipped") return `skipped (${s.reason ?? ""})`;
  const steps = s.steps
    .map((st) => `${st.name} ${st.status} ${st.fetched}/${st.kept}/${st.upserted}${st.truncated ? " truncated" : ""}`)
    .join("; ");
  const warning = s.steps.flatMap((st) => (st.status === "warning" ? st.warnings : []))[0];
  return (
    `${s.status}${s.dryRun ? " (dry run)" : ""} in ${Math.round(s.durationMs / 1000)}s — ${steps} (fetched/kept/upserted)` +
    ` — 면허 ${s.lookups.license}, 지역 ${s.lookups.region}, 첨부 ${s.lookups.attachments}, 기초금액 ${s.lookups.basePrice} (${s.basePricesFilled}), 늦은 첨부 ${s.lookups.lateAttachments} (${s.lateAttachmentsFound})` +
    ` — api ${s.variants.bids ?? "-"}/${s.variants.prespecs ?? "-"}, ${s.requests.total} requests, links ${s.linkedPrespecs}` +
    (s.pruned !== null ? `, pruned ${s.pruned}` : "") +
    (warning ? ` — ${warning}` : "")
  );
}
