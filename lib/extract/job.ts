import "server-only";

// The scheduled extraction run (vercel.json schedule "g2b-extract", every
// 30 minutes from 07:00 to 22:30 KST).
//
// - Candidates come from bids_current (0004): the latest 차수 of each 공고번호,
//   not cancelled, closing at least MIN_LEAD_HOURS from now, whose status is
//   pending / api_only, or failed with fewer than MAX_ATTEMPTS attempts and
//   past its backoff (extraction_meta.next_retry_at, filtered in the query).
//   Most urgent (earliest close_at) first. Rows the collector wrote in the
//   last SETTLE_MINUTES are left for the next run: a collect run writes each
//   notice twice (list, then lookups), and a write in between would void the
//   extraction's conditional update after the Claude call was paid for.
//   Without 0004 the job reads `bids` instead (cancelled notices dropped by
//   notice_kind; superseded 차수 are not filtered) and logs that once.
// - Attempts: extraction_meta.attempts counts failures since the notice last
//   changed (the collector resets the status to api_only on a change, which
//   restarts the count). A third failure keeps status `failed` with
//   gave_up: true, so the notice shows 확인필요 "첨부 문서를 자동으로 읽지 못함"
//   and is not picked again until it changes.
// - Backoff: every failed write sets next_retry_at, RETRY_BACKOFF_HOURS after
//   the run (1 h, 4 h, then 12 h by the number of failures so far), but never
//   later than RETRY_LEAD_MARGIN_MINUTES before the notice drops out of the
//   queue (close_at − MIN_LEAD_HOURS), so an outage of an hour or two does not
//   use up the three attempts of the most urgent notices.
// - Transient failures (download timeouts, connection or DNS errors, HTTP 5xx /
//   429 from the file server, an error page instead of the file, Claude
//   timeouts, 5xx and 429) are counted in extraction_meta.transient and back
//   off the same way, but the first FREE_TRANSIENT_FAILURES of them use no
//   attempt; later ones do, so a notice that always times out still stops
//   after a bounded number of tries. A run stops starting notices after
//   TRANSIENT_STREAK_STOP network-level failures in a row (every failure of the
//   notice a timeout, connection or DNS error, or HTTP 5xx / 429: the file
//   server or Claude is down for everyone). An error page instead of the file
//   does not count and ends the streak (that server answered; a login or viewer
//   page is often one notice's), and one slow notice does not stop it.
// - Time: notices are started only during the first START_BUDGET_MS of the
//   run (200 s of the 300 s function limit), at most MAX_NOTICES per run, 3 at
//   a time. Downloads and Claude calls in flight are aborted at DEADLINE_MS
//   (270 s); a notice cut off is left as it was and the next run takes it.
// - Re-extraction: when a run has room left after those, it takes extracted
//   notices whose result was made with an earlier EXTRACTION_VERSION
//   (prompt.ts; extraction_meta.v missing or different), most urgent first, so
//   a prompt change reaches the stored results within a few runs. A
//   re-extraction that does not produce a new result never downgrades the
//   notice: the earlier result stays, and extraction_meta records
//   upgrade_error and the version, so the notice is not taken again. A
//   transient failure first gets up to REEXTRACT_TRIES tries in all, each
//   after the same backoff as a failed new notice (upgrade_retry_at); the tries
//   are counted per version (upgrade_v).
// - Each result is written with the admin client, only if the row has not
//   changed since it was read (updated_at), so a collector refresh that
//   happened meanwhile is never overwritten with an older reading.
// - One collection_runs row per run (job = "extract"): fetched = candidates,
//   kept = notices finished, upserted = rows written. Rows a killed run left
//   "running" are closed as errors first (lib/jobs/runs.ts).

import type { AdminClient } from "../supabase/admin";
import { adminConfigured, createAdminClient } from "../supabase/admin";
import { toJson } from "../db/mappers";
import type { BidUpdate, CollectionRunUpdate } from "../db/types";
import { isMissingRelation, isUniqueViolation, logOnce } from "../jobs/pg";
import { expireStaleRuns, updateRun } from "../jobs/runs";
import { anthropicConfigured } from "./claude";
import { CANDIDATE_COLUMNS, extractNotice, type CandidateRow, type NoticeDeps, type NoticeResult } from "./notice";
import { EXTRACTION_VERSION } from "./prompt";
import type { ExtractionMetaRecord } from "./types";

/** Hard cap on notices started per run (bounds Claude spend per run). */
export const MAX_NOTICES = 40;
/** New notices are started only this long into the run. */
export const START_BUDGET_MS = 200_000;
/** Downloads and Claude calls still running at this point are aborted. */
export const DEADLINE_MS = 270_000;
/** A notice that failed this many times is not retried until it changes. */
export const MAX_ATTEMPTS = 3;
/** Notices closing sooner than this are not worth a Claude call. */
export const MIN_LEAD_HOURS = 2;
/** Rows written by the collector this recently are left for the next run. */
export const SETTLE_MINUTES = 5;
/** Wait before trying a failed notice again, by its failures so far (attempts + transient); the last value repeats. */
export const RETRY_BACKOFF_HOURS: readonly number[] = [1, 4, 12];
/** Transient failures per notice that do not use an attempt. */
export const FREE_TRANSIENT_FAILURES = 3;
/** A retry is due at least this long before the notice drops out of the queue (close_at − MIN_LEAD_HOURS). */
export const RETRY_LEAD_MARGIN_MINUTES = 30;
/** This many network-level transient failures in a row stop the run (the outage is not one notice's). */
export const TRANSIENT_STREAK_STOP = 3;
/** Tries at re-extracting a notice with the current EXTRACTION_VERSION when every failure was transient. */
export const REEXTRACT_TRIES = 3;
const CONCURRENCY = 3;
/** Do not start a notice with less time than this left before the deadline. */
const MIN_TIME_FOR_NOTICE_MS = 45_000;
const RECENT_RUN_MINUTES = 6;

export interface ExtractOptions {
  now?: Date;
  /** Hard cap on notices per run (default MAX_NOTICES). */
  limit?: number;
  /** Start new notices only this many ms into the run (default START_BUDGET_MS). */
  budgetMs?: number;
  /** Abort work in flight this many ms into the run (default DEADLINE_MS). */
  deadlineMs?: number;
  db?: AdminClient;
  deps?: Omit<NoticeDeps, "signal">;
  log?: (line: string) => void;
  /** Run even if another extract run started a few minutes ago. */
  force?: boolean;
}

export interface ExtractSummary {
  status: "ok" | "error" | "skipped";
  candidates: number;
  processed: number;
  written: number;
  /** Rows that changed while we read their attachments (not written). */
  conflicts: number;
  /** Notices left for the next run (time budget, rate limit, API outage). */
  deferred: number;
  byStatus: { extracted: number; failed: number; unsupported: number };
  /** Failed notices whose failure was transient (timeouts, HTTP 5xx / 429, connection errors). */
  transient: number;
  /** Failed notices that used their last attempt in this run. */
  gaveUp: number;
  /** Claude calls made. */
  calls: number;
  /**
   * Re-extraction of results from an earlier EXTRACTION_VERSION: queued, written
   * with a new result, and kept as they were because the new attempt failed.
   * Included in candidates, processed, written, conflicts, deferred and calls;
   * byStatus, transient and gaveUp count only re-extractions that were updated.
   */
  reextract: { candidates: number; updated: number; kept: number };
  note: string | null;
  durationMs: number;
}

export function describeExtract(s: ExtractSummary): string {
  if (s.status === "skipped") return `extract skipped: ${s.note ?? ""}`;
  const b = s.byStatus;
  const r = s.reextract;
  return [
    `extract ${s.status}: ${s.candidates} candidates, ${s.processed} done (extracted ${b.extracted}, failed ${b.failed} of which transient ${s.transient}, unsupported ${b.unsupported}, gave up ${s.gaveUp})`,
    r.candidates > 0 ? `re-extract ${r.candidates} queued (${r.updated} updated, ${r.kept} kept the earlier result)` : "",
    `${s.written} written, ${s.conflicts} conflicts, ${s.deferred} deferred, ${s.calls} Claude calls, ${Math.round(s.durationMs / 1000)}s`,
    s.note ? `note: ${s.note}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

type MetaRow = Pick<CandidateRow, "requirements_status" | "extraction_meta">;

function metaObject(row: MetaRow): { [k: string]: unknown } {
  const meta = row.extraction_meta;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as { [k: string]: unknown }) : {};
}

function metaField(
  row: MetaRow,
  key: "attempts" | "transient" | "next_retry_at" | "v" | "upgrade_v" | "upgrade_tries" | "upgrade_retry_at",
): unknown {
  return metaObject(row)[key];
}

/** The EXTRACTION_VERSION a stored result records, or null (results from before version 2 record none). */
export function versionOf(row: MetaRow): number | null {
  const v = metaField(row, "v");
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Failed re-extraction tries with the current EXTRACTION_VERSION so far (tries made for an earlier version do not count). */
export function reextractTriesOf(row: MetaRow): number {
  if (metaField(row, "upgrade_v") !== EXTRACTION_VERSION) return 0;
  const n = metaField(row, "upgrade_tries");
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/**
 * Failed attempts so far: 0 unless the status is failed (the collector's reset to
 * api_only restarts every count); a failure recorded before attempts were counted is 1.
 */
export function attemptsOf(row: MetaRow): number {
  if (row.requirements_status !== "failed") return 0;
  const n = metaField(row, "attempts");
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 1;
}

/** Transient failures so far: 0 unless the status is failed. */
export function transientOf(row: MetaRow): number {
  if (row.requirements_status !== "failed") return 0;
  const n = metaField(row, "transient");
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** When a failed row may be tried again (epoch ms), or null when it may be tried now. */
export function retryAtOf(row: MetaRow): number | null {
  if (row.requirements_status !== "failed") return null;
  const v = metaField(row, "next_retry_at");
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * next_retry_at after a notice's `failures`-th failure (attempts + transient):
 * RETRY_BACKOFF_HOURS from `now`, but never later than RETRY_LEAD_MARGIN_MINUTES
 * before close_at − MIN_LEAD_HOURS, and never before `now`.
 */
export function nextRetryAt(failures: number, now: Date, closeAt: string | null): string {
  const hours = RETRY_BACKOFF_HOURS[Math.min(Math.max(failures, 1), RETRY_BACKOFF_HOURS.length) - 1];
  let t = now.getTime() + hours * 3_600_000;
  const close = closeAt ? Date.parse(closeAt) : NaN;
  if (Number.isFinite(close)) t = Math.min(t, close - MIN_LEAD_HOURS * 3_600_000 - RETRY_LEAD_MARGIN_MINUTES * 60_000);
  return new Date(Math.max(t, now.getTime())).toISOString();
}

/** True when the row should be extracted now (the query filters the same; this guards the client side). */
export function isCandidate(row: CandidateRow, minCloseIso: string, now: Date): boolean {
  if (/취소/.test(row.notice_kind ?? "")) return false;
  if (!row.close_at || Date.parse(row.close_at) < Date.parse(minCloseIso)) return false;
  if (row.requirements_status === "pending" || row.requirements_status === "api_only") return true;
  if (row.requirements_status !== "failed" || attemptsOf(row) >= MAX_ATTEMPTS) return false;
  const retryAt = retryAtOf(row);
  return retryAt === null || retryAt < now.getTime();
}

/**
 * True when an extracted notice's result predates EXTRACTION_VERSION, it is still worth
 * a call, and no backoff from a transient failure holds it back (the query filters the same).
 */
export function isReextractCandidate(row: CandidateRow, minCloseIso: string, now: Date): boolean {
  if (/취소/.test(row.notice_kind ?? "")) return false;
  if (!row.close_at || Date.parse(row.close_at) < Date.parse(minCloseIso)) return false;
  if (row.requirements_status !== "extracted" || versionOf(row) === EXTRACTION_VERSION) return false;
  const v = metaField(row, "upgrade_retry_at");
  const retryAt = typeof v === "string" ? Date.parse(v) : NaN;
  return !Number.isFinite(retryAt) || retryAt < now.getTime();
}

async function recentRun(db: AdminClient, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - RECENT_RUN_MINUTES * 60_000).toISOString();
  const { data, error } = await db.from("collection_runs").select("id").eq("job", "extract").eq("status", "running").gte("started_at", since).limit(1);
  if (error) throw new Error(`collection_runs 조회 실패: ${error.message}`);
  return (data?.length ?? 0) > 0;
}

/** Without the or() filters, read this many times the usual rows (at most UNFILTERED_FETCH_MAX). */
const UNFILTERED_FETCH_FACTOR = 4;
const UNFILTERED_FETCH_MAX = 400;

/** A PostgREST request-parse error (PGRST100 and the other PGRST1xx codes), not a database error. */
export function isFilterParseError(error: { code?: string | null; message?: string }): boolean {
  return typeof error.code === "string" && /^PGRST1\d\d$/.test(error.code);
}

/** The queue, most urgent first. */
async function loadQueue(db: AdminClient, now: Date, fetchLimit: number, log: (line: string) => void): Promise<CandidateRow[]> {
  const minClose = new Date(now.getTime() + MIN_LEAD_HOURS * 3_600_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_MINUTES * 60_000).toISOString();
  const statuses = ["pending", "api_only", "failed"] as const;
  const retriesLeft = Array.from({ length: MAX_ATTEMPTS }, (_, i) => i).join(",");
  // failed rows only while attempts < MAX_ATTEMPTS (attempts missing: an older failure, retried) …
  const retryable = `requirements_status.neq.failed,extraction_meta->>attempts.is.null,extraction_meta->>attempts.in.(${retriesLeft})`;
  // … and once their backoff is over. Filtered here, not only in isCandidate, so rows waiting
  // out a backoff never take the fetch slots of the ones behind them. next_retry_at is always
  // written by toISOString(), so the text comparison (->>) is the time order. The value has
  // neither "," nor ")", which end a value in a PostgREST logic tree; the JSON-path column is
  // the same form as in `retryable`. Separate .or() filters are ANDed.
  const due = `requirements_status.neq.failed,extraction_meta->>next_retry_at.is.null,extraction_meta->>next_retry_at.lt.${now.toISOString()}`;

  // `logic` adds the two .or() filters; without them the failed rows are filtered by
  // isCandidate only, from a larger fetch.
  const size = (logic: boolean) => (logic ? fetchLimit : Math.min(fetchLimit * UNFILTERED_FETCH_FACTOR, UNFILTERED_FETCH_MAX));
  const query = (relation: "bids_current" | "bids", logic: boolean) => {
    if (relation === "bids_current") {
      const q = db.from("bids_current").select(CANDIDATE_COLUMNS).eq("is_sw", true).eq("cancelled", false).in("requirements_status", [...statuses]);
      return (logic ? q.or(retryable).or(due) : q)
        .gte("close_at", minClose)
        .lt("updated_at", settled)
        .order("close_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(size(logic));
    }
    const q = db.from("bids").select(CANDIDATE_COLUMNS).eq("is_sw", true).in("requirements_status", [...statuses]);
    return (logic ? q.or(retryable).or(due) : q)
      .gte("close_at", minClose)
      .lt("updated_at", settled)
      .order("close_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(size(logic));
  };

  // If PostgREST rejects the JSON-path filters inside or=(...) (a parse error, PGRST100,
  // never seen against a live server here), read without them and filter in code rather
  // than failing every run. Rows waiting out a backoff may then take some fetch slots.
  const read = async (relation: "bids_current" | "bids") => {
    const first = await query(relation, true);
    if (!first.error || !isFilterParseError(first.error)) return first;
    logOnce(
      "extract-queue-logic-filter",
      `[extract] ${relation} 조회가 or() 필터를 거부함(${first.error.code ?? first.error.message}); 필터 없이 읽고 코드에서 거름`,
      log,
    );
    return query(relation, false);
  };

  const current = await read("bids_current");
  let rows: unknown[] | null = current.data;
  if (current.error) {
    if (!isMissingRelation(current.error)) throw new Error(`bids_current 조회 실패: ${current.error.message}`);
    logOnce("bids-current-missing", "[extract] bids_current view not found (apply supabase/migrations/0004_feed_jobs_limits.sql); reading bids, superseded 차수 included", log);
    const fallback = await read("bids");
    if (fallback.error) throw new Error(`bids 조회 실패: ${fallback.error.message}`);
    rows = fallback.data;
  }
  return ((rows ?? []) as unknown as CandidateRow[]).filter((r) => isCandidate(r, minClose, now));
}

/**
 * Extracted notices whose result predates EXTRACTION_VERSION, most urgent first.
 * Optional work: when they cannot be read (no bids_current, a filter the server
 * rejects, a database error) the run goes on without them.
 */
async function loadReextract(db: AdminClient, now: Date, limit: number, log: (line: string) => void): Promise<CandidateRow[]> {
  if (limit <= 0) return [];
  const minClose = new Date(now.getTime() + MIN_LEAD_HOURS * 3_600_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_MINUTES * 60_000).toISOString();
  const { data, error } = await db
    .from("bids_current")
    .select(CANDIDATE_COLUMNS)
    .eq("is_sw", true)
    .eq("cancelled", false)
    .eq("requirements_status", "extracted")
    // v is missing on results from before version 2; ->> of a missing key is null, which neq never matches.
    .or(`extraction_meta->>v.is.null,extraction_meta->>v.neq.${EXTRACTION_VERSION}`)
    // … and not waiting out a transient failure's backoff (written by toISOString(), so text order is time order).
    .or(`extraction_meta->>upgrade_retry_at.is.null,extraction_meta->>upgrade_retry_at.lt.${now.toISOString()}`)
    .gte("close_at", minClose)
    .lt("updated_at", settled)
    .order("close_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);
  if (error) {
    logOnce("extract-reextract-query", `[extract] 재추출 대상을 읽지 못해 건너뜀(${error.code ?? error.message.slice(0, 160)})`, log);
    return [];
  }
  return ((data ?? []) as unknown as CandidateRow[]).filter((r) => isReextractCandidate(r, minClose, now));
}

export async function runExtract(options: ExtractOptions = {}): Promise<ExtractSummary> {
  const started = Date.now();
  const now = options.now ?? new Date();
  const log = options.log ?? ((line: string) => console.log(line));
  const limit = Math.max(0, options.limit ?? MAX_NOTICES);
  const budgetMs = options.budgetMs ?? START_BUDGET_MS;
  const deadlineMs = options.deadlineMs ?? DEADLINE_MS;

  if (!options.db && !adminConfigured()) throw new Error("NEXT_PUBLIC_SUPABASE_URL과 SUPABASE_SECRET_KEY가 설정되지 않았습니다");
  if (!options.deps?.claude && !anthropicConfigured()) throw new Error("ANTHROPIC_API_KEY가 설정되지 않았습니다");
  const db = options.db ?? createAdminClient();

  const summary: ExtractSummary = {
    status: "ok",
    candidates: 0,
    processed: 0,
    written: 0,
    conflicts: 0,
    deferred: 0,
    byStatus: { extracted: 0, failed: 0, unsupported: 0 },
    transient: 0,
    gaveUp: 0,
    calls: 0,
    reextract: { candidates: 0, updated: 0, kept: 0 },
    note: null,
    durationMs: 0,
  };
  /** The final summary, logged as one line (like runCollect) so the schedule's function log shows the outcome. */
  const done = (): ExtractSummary => {
    const final = { ...summary, durationMs: Date.now() - started };
    log(`[extract] ${describeExtract(final)}`);
    return final;
  };

  await expireStaleRuns(db, "extract", log);
  if (!options.force && (await recentRun(db, now))) {
    summary.status = "skipped";
    summary.note = `최근 ${RECENT_RUN_MINUTES}분 안에 시작한 추출 작업이 아직 실행 중`;
    return done();
  }

  // With 0004's collection_runs_one_running_idx a second 'running' row fails with 23505: another
  // run started between the check above and this insert. Without the index the check above is all.
  const { data: run, error: runError } = await db.from("collection_runs").insert({ job: "extract", status: "running" }).select("id").single();
  if (runError) {
    if (isUniqueViolation(runError)) {
      summary.status = "skipped";
      summary.note = "다른 추출 작업이 실행 중이라 건너뜀";
      return done();
    }
    throw new Error(`collection_runs 기록 실패: ${runError.message}`);
  }
  const runId = run.id;

  const notes: string[] = [];
  try {
    // A few more than the cap: a row can still drop out on the client-side check.
    const fresh = (await loadQueue(db, now, limit * 2, log)).slice(0, limit);
    // Results from an earlier prompt version fill the room the new notices leave.
    const reextract = await loadReextract(db, now, limit - fresh.length, log);
    const queue = [...fresh, ...reextract];
    summary.candidates = queue.length;
    summary.reextract.candidates = reextract.length;

    const elapsed = () => Date.now() - started;
    const deadline = AbortSignal.timeout(Math.max(1_000, deadlineMs - elapsed()));
    let stop: string | null = null;
    /** Network-level failures in a row (NoticeResult.network); any other result ends the streak. */
    let networkStreak = 0;

    /**
     * A re-extraction that produced no new result: keep the notice's earlier result and
     * record why, with the current version unless a transient failure has a try left.
     */
    const keepEarlier = async (row: CandidateRow, result: NoticeResult, transient: boolean) => {
      const tries = reextractTriesOf(row) + 1;
      const tryAgain = transient && tries < REEXTRACT_TRIES;
      // A transient failure waits like a failed new notice (1 h, then 4 h); anything else ends the tries.
      const retryAt = tryAgain ? nextRetryAt(tries, now, row.close_at) : null;
      const { upgrade_retry_at: _stale, ...earlier } = metaObject(row);
      const meta = {
        ...earlier,
        upgrade_error: result.meta.error ?? "알 수 없는 오류",
        upgrade_v: EXTRACTION_VERSION,
        upgrade_tries: tries,
        ...(retryAt ? { upgrade_retry_at: retryAt } : { v: EXTRACTION_VERSION }),
      };
      // updated_at stays: the notice itself did not change.
      const { data: written, error: writeError } = await db
        .from("bids")
        .update({ extraction_meta: toJson(meta) })
        .eq("id", row.id)
        .eq("updated_at", row.updated_at)
        .select("id");
      if (writeError) {
        notes.push(`${row.id} 저장 실패: ${writeError.message}`);
        return;
      }
      if (!written || written.length === 0) {
        summary.conflicts++;
        return;
      }
      summary.written++;
      summary.reextract.kept++;
      log(
        `[extract] ${row.id}: re-extract ${result.status} (${meta.upgrade_error}), earlier result kept${retryAt ? `, try ${tries}/${REEXTRACT_TRIES}, again after ${retryAt}` : ""}`,
      );
    };

    const handle = async (row: CandidateRow, result: NoticeResult) => {
      if (result.calledClaude) summary.calls++;
      if (result.fatal) {
        stop ??= result.fatal;
        summary.status = "error";
      } else if (result.stopRun && !stop) {
        stop = result.meta.error ?? "중단";
      }
      if (!result.update || !result.status) {
        summary.deferred++;
        return;
      }
      summary.processed++;

      const failed = result.status === "failed";
      const transient = failed && result.transient === true;
      // Re-extractions count toward the outage streak too: the cause is the same.
      if (transient && result.network === true) {
        networkStreak++;
        if (networkStreak >= TRANSIENT_STREAK_STOP && !stop) stop = `일시 오류가 ${networkStreak}건 연속(${result.meta.error ?? "알 수 없는 오류"})`;
      } else {
        networkStreak = 0;
      }

      const reextracting = row.requirements_status === "extracted";
      if (reextracting && result.status !== "extracted") {
        await keepEarlier(row, result, transient);
        return;
      }
      if (transient) summary.transient++;
      if (result.status === "extracted" || result.status === "failed" || result.status === "unsupported") summary.byStatus[result.status]++;

      let attempts = attemptsOf(row) + 1;
      let transients = transientOf(row);
      if (transient) {
        transients++;
        // The first FREE_TRANSIENT_FAILURES transient failures use no attempt.
        if (transients <= FREE_TRANSIENT_FAILURES) attempts--;
      }
      const meta: ExtractionMetaRecord = { ...result.meta, attempts };
      const gaveUp = failed && attempts >= MAX_ATTEMPTS;
      if (failed) {
        meta.last_error = result.meta.error ?? "알 수 없는 오류";
        if (transients > 0) meta.transient = transients;
        if (gaveUp) meta.gave_up = true;
        // Failures so far: every transient one, plus the attempts not already counted among them.
        else meta.next_retry_at = nextRetryAt(transients + attempts - Math.max(0, transients - FREE_TRANSIENT_FAILURES), now, row.close_at);
      }
      const update: BidUpdate = { ...result.update, extraction_meta: toJson(meta) };

      const { data: written, error: writeError } = await db.from("bids").update(update).eq("id", row.id).eq("updated_at", row.updated_at).select("id");
      if (writeError) {
        notes.push(`${row.id} 저장 실패: ${writeError.message}`);
        return;
      }
      if (!written || written.length === 0) {
        summary.conflicts++;
        return;
      }
      summary.written++;
      if (reextracting) summary.reextract.updated++;
      if (gaveUp) summary.gaveUp++;
      const attemptNote = failed
        ? `, attempt ${attempts}/${MAX_ATTEMPTS}${transient ? `, transient ${transients}` : ""}${gaveUp ? ", no more retries" : `, retry after ${meta.next_retry_at}`}`
        : "";
      log(`[extract] ${row.id}: ${result.status}${result.meta.error ? ` (${result.meta.error})` : ""}${attemptNote}`);
    };

    const worker = async () => {
      for (;;) {
        if (stop || deadline.aborted) return;
        if (elapsed() >= budgetMs || deadlineMs - elapsed() < MIN_TIME_FOR_NOTICE_MS) return;
        const row = queue.shift();
        if (!row) return;
        let result: NoticeResult;
        try {
          result = await extractNotice(row, { ...options.deps, signal: deadline });
        } catch (err) {
          notes.push(`${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`);
          summary.deferred++;
          continue;
        }
        await handle(row, result);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

    summary.deferred += queue.length;
    if (stop) notes.unshift(`중단: ${stop}`);
    else if (queue.length > 0) notes.unshift(`시간 한도로 ${queue.length}건을 다음 실행으로 넘김`);
  } catch (err) {
    summary.status = "error";
    notes.unshift(err instanceof Error ? err.message : String(err));
  } finally {
    summary.note = notes.length ? notes.join(" / ").slice(0, 1000) : null;
    const update: CollectionRunUpdate = {
      finished_at: new Date().toISOString(),
      fetched: summary.candidates,
      kept: summary.processed,
      upserted: summary.written,
      status: summary.status === "error" ? "error" : "ok",
      error: summary.note,
    };
    await updateRun(db, runId, update, log);
  }
  return done();
}
