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
// Budget per run, at numOfRows 999 (spec.ts PAGE_SIZE):
//   공고 목록       2 tracks × ⌈~1,500 / 999⌉ ≈ 4 requests
//   면허제한 (range) ~6,000–9,000 rows of every 업무구분 ≈ 7–10
//   지역 (range)    ~3,000–5,000 rows ≈ 4–6
//   per-notice      ≤ PER_NOTICE_LOOKUP_CAP (40) per operation, usually 0–10
//   첨부 (v1.3)     ≤ 40, only for new notices without URLs
//   사전규격        2 tracks × 1 ≈ 2
//   ≈ 20–30 requests per run; 4 runs a day ≈ 100–150 per day across
//   operations, far below 1,000 per operation per day. If the API only takes
//   100 rows per page, list calls are capped at ELIGIBILITY_MAX_PAGES (60)
//   pages: ≤ 240 per operation per day. Time: well under a minute normally;
//   optional steps stop starting after `budgetMs` (default 200 s) so the
//   300 s function limit is never reached.

import { adminConfigured, createAdminClient, type AdminClient } from "../supabase/admin";
import type { Attachment } from "../domain/types";
import type { CollectionRunUpdate } from "../db/types";
import { createG2bClient, type G2bClient, type QueryParams } from "./client";
import { G2bError, G2bKeyError, G2bQuotaError, redactSecret, type G2bItem } from "./envelope";
import { mergeBid, mergeLinks, EXISTING_BID_COLUMNS, type ExistingBid, type MergeDecision } from "./merge";
import { attachmentsFromRows, field, groupByNotice, noticeKey, normalizeBid, parseKst, type BidWrite, type NoticeFacts, type NormalizedBid } from "./normalize";
import { normalizePrespec, type NormalizedPrespec, type PrespecWrite } from "./prespec";
import {
  ATTACHMENT_FIELDS,
  ATTACHMENT_OP_VARIANTS,
  BID_FIELDS,
  BID_SERVICE,
  INQRY_DIV,
  OPS,
  PER_NOTICE_LOOKUP_CAP,
  PRESPEC_SERVICE,
  RANGE_INQRY_DIV,
  type ServiceSpec,
} from "./spec";
import { DEFAULT_LOOKBACK_HOURS, trackWindows, windowParams, type QueryWindow, type Track } from "./window";

export interface CollectOptions {
  now?: Date;
  /** Lookback in hours (default 48). Longer ranges are split into API-sized windows. */
  hours?: number;
  /** Run even if another collect run started in the last RECENT_RUN_MINUTES. */
  force?: boolean;
  /** Fetch and normalize only: no database reads or writes. */
  dryRun?: boolean;
  /** After this many ms, optional steps (fallbacks, 첨부, 사전규격, links) are skipped. Default 200 s. */
  budgetMs?: number;
  includePrespecs?: boolean;
  /** Injected for tests and scripts. */
  client?: G2bClient;
  db?: AdminClient;
  log?: (line: string) => void;
}

export type StepStatus = "ok" | "error" | "skipped";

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
  status: "ok" | "partial" | "error" | "skipped";
  reason?: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  variants: { bids: string | null; prespecs: string | null };
  steps: StepSummary[];
  lookups: { license: LookupMode; region: LookupMode; attachments: LookupMode };
  linkedPrespecs: number;
  requests: { total: number; byOperation: { [operation: string]: number } };
  /** A few normalized rows, in dry runs only. */
  sample?: { id: string; title: string; agency: string; method: string; localGov: boolean; requirements: unknown; attachments: number }[];
}

/** A collect run that started this recently (and has not failed) makes a new one skip. */
export const RECENT_RUN_MINUTES = 20;
/** Extra lookback for the 면허제한 / 지역 ranges, so rows registered before 게시 are included. */
export const ELIGIBILITY_MARGIN_HOURS = 24;
export const ELIGIBILITY_MAX_PAGES = 60;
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

/** True for a notice posted inside [from, to]: a range of rows registered in [from − margin, to] covers it. */
function postedWithin(item: G2bItem, from: Date, to: Date): boolean {
  const iso = parseKst(field(item, BID_FIELDS.postedAt));
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && t >= from.getTime() && t <= to.getTime();
}

/**
 * 면허제한 or 지역 rows for the notices in `items`: one date-range query
 * (covers notices posted inside the notice window), then per-notice queries
 * for up to PER_NOTICE_LOOKUP_CAP of `needPerNotice` keys the range missed.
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

/** Per-notice lookups for keys not covered yet. Stops on a quota or key error. */
async function perNoticeLookup(
  client: G2bClient,
  operation: string,
  keys: string[],
  lookup: Lookup,
  secret: string,
): Promise<void> {
  const todo = keys.filter((k) => !lookup.covered.has(k)).slice(0, PER_NOTICE_LOOKUP_CAP);
  if (todo.length === 0) return;
  let stop = false;
  let failures = 0;
  await mapLimit(todo, 4, async (k) => {
    if (stop) return;
    const [no, ord] = splitKey(k);
    try {
      const r = await client.list(BID_SERVICE, operation, { inqryDiv: INQRY_DIV.byNumber, bidNtceNo: no, bidNtceOrd: ord }, { maxPages: 2 });
      const mine = r.items.filter((it) => noticeKey(it) === k);
      if (mine.length) lookup.rows.set(k, mine);
      lookup.covered.add(k);
    } catch (err) {
      failures++;
      if (err instanceof G2bQuotaError || err instanceof G2bKeyError) stop = true;
      lookup.warning ??= `${operation} 개별 조회 실패: ${errorText(err, secret)}`;
    }
  });
  lookup.mode = lookup.mode === "range" ? "range+per-notice" : "per-notice";
  if (failures === todo.length) lookup.mode = "failed";
}

function splitKey(key: string): [string, string] {
  const i = key.lastIndexOf("-");
  return [key.slice(0, i), key.slice(i + 1)];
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

async function startRun(db: AdminClient | null, step: StepSummary, from: Date, to: Date): Promise<number | null> {
  if (!db) return null;
  const { data, error } = await db
    .from("collection_runs")
    .insert({ job: "collect", track: step.name, window_from: from.toISOString(), window_to: to.toISOString(), status: "running" })
    .select("id")
    .single();
  if (error) throw new Error(`collection_runs 기록 실패: ${error.message}`);
  return data.id;
}

async function finishRun(db: AdminClient | null, id: number | null, step: StepSummary): Promise<void> {
  if (!db || id === null) return;
  const note = step.error ?? (step.warnings.length ? `경고: ${step.warnings.join(" / ")}` : null);
  const update: CollectionRunUpdate = {
    finished_at: new Date().toISOString(),
    fetched: step.fetched,
    kept: step.kept,
    upserted: step.upserted,
    status: step.status === "error" ? "error" : "ok",
    error: note ? note.slice(0, 1000) : null,
  };
  const { error } = await db.from("collection_runs").update(update).eq("id", id);
  if (error) console.error(`[collect] collection_runs 갱신 실패: ${error.message}`);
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

export async function runCollect(options: CollectOptions = {}): Promise<CollectSummary> {
  const startedMs = Date.now();
  const now = options.now ?? new Date();
  const hours = options.hours ?? DEFAULT_LOOKBACK_HOURS;
  const log = options.log ?? ((line: string) => console.log(line));
  const budgetMs = options.budgetMs ?? 200_000;
  const overBudget = () => Date.now() - startedMs > budgetMs;
  const dryRun = Boolean(options.dryRun);
  const secret = process.env.DATA_GO_KR_SERVICE_KEY ?? "";

  if (!options.client && !secret.trim()) throw new Error("DATA_GO_KR_SERVICE_KEY가 설정되지 않았습니다");
  const db = dryRun ? null : (options.db ?? (adminConfigured() ? createAdminClient() : null));
  if (!dryRun && !db) throw new Error("NEXT_PUBLIC_SUPABASE_URL과 SUPABASE_SECRET_KEY가 설정되지 않았습니다");
  const client = options.client ?? createG2bClient({ serviceKey: secret, log });

  const base = {
    dryRun,
    startedAt: new Date(startedMs).toISOString(),
    variants: { bids: null as string | null, prespecs: null as string | null },
    lookups: { license: "skipped" as LookupMode, region: "skipped" as LookupMode, attachments: "skipped" as LookupMode },
    linkedPrespecs: 0,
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
    await finishRun(db, id, step);
  };

  const runIds: { [K in Track]: number | null } = { registered: null, changed: null };
  try {
    for (const t of tracks) runIds[t] = await begin(steps[t], noticeWindow.from, noticeWindow.to);

    // 1. 공고 목록, both tracks.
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
    const allItems = [...lists.registered.items, ...lists.changed.items];

    // 2. 면허제한 and 참가가능지역, shared by both tracks.
    const emptyLookup = (): Lookup => ({ rows: new Map(), covered: new Set(), mode: "skipped" });
    let license = emptyLookup();
    let region = emptyLookup();
    if (allItems.length > 0) {
      license = await eligibilityLookup(client, OPS.bidLicenseLimit, rangeWindows, noticeWindow, allItems, log, secret);
      region = await eligibilityLookup(client, OPS.bidRegion, rangeWindows, noticeWindow, allItems, log, secret);
    }

    const factsFor = (key: string, extra?: Attachment[]): NoticeFacts => ({
      licenseRows: license.rows.get(key),
      licenseCovered: license.covered.has(key),
      regionRows: region.rows.get(key),
      regionCovered: region.covered.has(key),
      extraAttachments: extra,
    });
    const normalizeAll = (items: G2bItem[], extras?: Map<string, Attachment[]>) =>
      dedupe(
        items
          .map((it) => {
            const k = noticeKey(it);
            return k ? normalizeBid(it, factsFor(k, extras?.get(k)), now) : null;
          })
          .filter((n): n is NormalizedBid => n !== null),
      );

    // 3. Which kept notices still need per-notice lookups: new ones the range did not cover.
    const kept = normalizeAll(allItems).filter((n) => n.sw.isSw);
    const checked = new Set(kept.map((n) => n.row.id));
    const existing = db ? await readExistingBids(db, [...checked]) : new Map<string, ExistingBid>();
    const isNew = (id: string) => !existing.has(id);
    const byUrgency = (a: NormalizedBid, b: NormalizedBid) => (a.row.close_at ?? "9").localeCompare(b.row.close_at ?? "9");
    const needs = kept.filter((n) => isNew(n.row.id)).sort(byUrgency).map((n) => n.row.id);
    if (!overBudget()) {
      await perNoticeLookup(client, OPS.bidLicenseLimit, needs, license, secret);
      await perNoticeLookup(client, OPS.bidRegion, needs, region, secret);
    }

    // 4. 첨부파일 (v1.3 only): new notices whose list item has no attachment URLs.
    const extras = new Map<string, Attachment[]>();
    const attachmentMode = await (async (): Promise<LookupMode> => {
      const variant = client.variantOf(BID_SERVICE);
      if (!variant || !ATTACHMENT_OP_VARIANTS.includes(variant)) return "skipped";
      const missing = kept
        .filter((n) => isEmptyJsonArray(n.row.attachments) && (isNew(n.row.id) || isEmptyJsonArray(existing.get(n.row.id)?.attachments)))
        .sort(byUrgency)
        .slice(0, PER_NOTICE_LOOKUP_CAP);
      if (missing.length === 0 || overBudget()) return "skipped";
      let ok = 0;
      let stop = false;
      await mapLimit(missing, 4, async (n) => {
        if (stop) return;
        try {
          const params: QueryParams = { inqryDiv: INQRY_DIV.byNumber, bidNtceNo: n.row.bid_no, bidNtceOrd: n.row.bid_ord };
          const r = await client.list(BID_SERVICE, OPS.bidAttachments, params, { maxPages: 2 });
          // Rows of this 차수; rows that do not say which 차수 count for every 차수.
          const mine = r.items.filter((it) => !field(it, ATTACHMENT_FIELDS.ord) || noticeKey(it, ATTACHMENT_FIELDS.no, ATTACHMENT_FIELDS.ord) === n.row.id);
          const files = attachmentsFromRows(mine, ATTACHMENT_FIELDS.name, ATTACHMENT_FIELDS.url);
          if (files.length) extras.set(n.row.id, files);
          ok++;
        } catch (err) {
          if (err instanceof G2bQuotaError || err instanceof G2bKeyError || (err instanceof G2bError && err.kind === "noService")) stop = true;
        }
      });
      return ok > 0 ? "per-notice" : "failed";
    })();

    base.lookups = { license: license.mode, region: region.mode, attachments: attachmentMode };
    for (const t of tracks) {
      for (const w of [license.warning, region.warning]) if (w) steps[t].warnings.push(w);
    }

    // 5. Normalize again with everything looked up, merge with stored rows, write per track.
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
        const keptHere = normalizeAll(lists[t].items, extras).filter((n) => n.sw.isSw);
        step.kept = keptHere.length;
        allKept.push(...keptHere);
        const todo = keptHere.filter((n) => !written.has(n.row.id));
        // Rows that became SW only after the per-notice lookups were not read yet.
        const unread = todo.map((n) => n.row.id).filter((id) => !checked.has(id));
        if (db && unread.length) {
          for (const [id, row] of await readExistingBids(db, unread)) existing.set(id, row);
          for (const id of unread) checked.add(id);
        }
        const merged: { row: BidWrite; decision: MergeDecision }[] = todo.map((n) => mergeBid(existing.get(n.row.id) ?? null, n));
        step.inserted = merged.filter((m) => m.decision === "insert").length;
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
        const runId = await begin(step, noticeWindow.from, noticeWindow.to);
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

    const bidSteps = [steps.registered, steps.changed];
    const anyError = allSteps.some((s) => s.status === "error");
    const allBidsFailed = bidSteps.every((s) => s.status === "error");
    const status: CollectSummary["status"] = allBidsFailed ? "error" : anyError ? "partial" : "ok";
    const summary = finish(status, allSteps, { linkedPrespecs: linked, ...(dryRun ? { sample } : {}) });
    log(`[collect] ${describeSummary(summary)}`);
    return summary;
  } catch (err) {
    const message = errorText(err, secret);
    for (const [id, step] of open) {
      step.status = "error";
      step.error = message;
      await finishRun(db, id, step);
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
  return (
    `${s.status}${s.dryRun ? " (dry run)" : ""} in ${Math.round(s.durationMs / 1000)}s — ${steps} (fetched/kept/upserted)` +
    ` — 면허 ${s.lookups.license}, 지역 ${s.lookups.region}, 첨부 ${s.lookups.attachments}` +
    ` — api ${s.variants.bids ?? "-"}/${s.variants.prespecs ?? "-"}, ${s.requests.total} requests, links ${s.linkedPrespecs}`
  );
}
