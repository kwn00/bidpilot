import "server-only";

// The scheduled extraction run (vercel.json schedule "g2b-extract", every
// 30 minutes from 07:00 to 22:30 KST).
//
// - Candidates come from bids_current (0004): the latest 차수 of each 공고번호,
//   not cancelled, closing at least MIN_LEAD_HOURS from now, whose status is
//   pending / api_only, or failed with fewer than MAX_ATTEMPTS attempts.
//   Most urgent (earliest close_at) first. Rows the collector wrote in the
//   last SETTLE_MINUTES are left for the next run: a collect run writes each
//   notice twice (list, then lookups), and a write in between would void the
//   extraction's conditional update after the Claude call was paid for.
//   Without 0004 the job reads `bids` instead (cancelled notices dropped by
//   notice_kind; superseded 차수 are not filtered) and logs that once.
// - Attempts: extraction_meta.attempts counts tries since the notice last
//   changed (the collector resets the status to api_only on a change, which
//   restarts the count). A third failure keeps status `failed` with
//   gave_up: true, so the notice shows 확인필요 "첨부 문서를 자동으로 읽지 못함"
//   and is not picked again until it changes.
// - Time: notices are started only during the first START_BUDGET_MS of the
//   run (200 s of the 300 s function limit), at most MAX_NOTICES per run, 3 at
//   a time. Downloads and Claude calls in flight are aborted at DEADLINE_MS
//   (270 s); a notice cut off is left as it was and the next run takes it.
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
import { isMissingRelation, logOnce } from "../jobs/pg";
import { expireStaleRuns, updateRun } from "../jobs/runs";
import { anthropicConfigured } from "./claude";
import { CANDIDATE_COLUMNS, extractNotice, type CandidateRow, type NoticeDeps, type NoticeResult } from "./notice";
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
  /** Failed notices that used their last attempt in this run. */
  gaveUp: number;
  /** Claude calls made. */
  calls: number;
  note: string | null;
  durationMs: number;
}

export function describeExtract(s: ExtractSummary): string {
  if (s.status === "skipped") return `extract skipped: ${s.note ?? ""}`;
  const b = s.byStatus;
  return [
    `extract ${s.status}: ${s.candidates} candidates, ${s.processed} done (extracted ${b.extracted}, failed ${b.failed}, unsupported ${b.unsupported}, gave up ${s.gaveUp})`,
    `${s.written} written, ${s.conflicts} conflicts, ${s.deferred} deferred, ${s.calls} Claude calls, ${Math.round(s.durationMs / 1000)}s`,
    s.note ? `note: ${s.note}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** Failed attempts so far: 0 unless the status is failed; a failure recorded before attempts were counted is 1. */
export function attemptsOf(row: Pick<CandidateRow, "requirements_status" | "extraction_meta">): number {
  if (row.requirements_status !== "failed") return 0;
  const meta = row.extraction_meta;
  const n = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as { attempts?: unknown }).attempts : undefined;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/** True when the row should be extracted now (the query filters the same; this guards the client side). */
export function isCandidate(row: CandidateRow, minCloseIso: string): boolean {
  if (/취소/.test(row.notice_kind ?? "")) return false;
  if (!row.close_at || Date.parse(row.close_at) < Date.parse(minCloseIso)) return false;
  if (row.requirements_status === "pending" || row.requirements_status === "api_only") return true;
  return row.requirements_status === "failed" && attemptsOf(row) < MAX_ATTEMPTS;
}

async function recentRun(db: AdminClient, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - RECENT_RUN_MINUTES * 60_000).toISOString();
  const { data, error } = await db.from("collection_runs").select("id").eq("job", "extract").eq("status", "running").gte("started_at", since).limit(1);
  if (error) throw new Error(`collection_runs 조회 실패: ${error.message}`);
  return (data?.length ?? 0) > 0;
}

/** The queue, most urgent first. */
async function loadQueue(db: AdminClient, now: Date, fetchLimit: number, log: (line: string) => void): Promise<CandidateRow[]> {
  const minClose = new Date(now.getTime() + MIN_LEAD_HOURS * 3_600_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_MINUTES * 60_000).toISOString();
  const statuses = ["pending", "api_only", "failed"] as const;
  const retriesLeft = Array.from({ length: MAX_ATTEMPTS }, (_, i) => i).join(",");
  // failed rows only while attempts < MAX_ATTEMPTS (attempts missing: an older failure, retried).
  const retryable = `requirements_status.neq.failed,extraction_meta->>attempts.is.null,extraction_meta->>attempts.in.(${retriesLeft})`;

  const current = await db
    .from("bids_current")
    .select(CANDIDATE_COLUMNS)
    .eq("cancelled", false)
    .in("requirements_status", [...statuses])
    .or(retryable)
    .gte("close_at", minClose)
    .lt("updated_at", settled)
    .order("close_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(fetchLimit);
  let rows: unknown[] | null = current.data;
  if (current.error) {
    if (!isMissingRelation(current.error)) throw new Error(`bids_current 조회 실패: ${current.error.message}`);
    logOnce("bids-current-missing", "[extract] bids_current view not found (apply supabase/migrations/0004_feed_jobs_limits.sql); reading bids, superseded 차수 included", log);
    const fallback = await db
      .from("bids")
      .select(CANDIDATE_COLUMNS)
      .in("requirements_status", [...statuses])
      .or(retryable)
      .gte("close_at", minClose)
      .lt("updated_at", settled)
      .order("close_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(fetchLimit);
    if (fallback.error) throw new Error(`bids 조회 실패: ${fallback.error.message}`);
    rows = fallback.data;
  }
  return ((rows ?? []) as unknown as CandidateRow[]).filter((r) => isCandidate(r, minClose));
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
    gaveUp: 0,
    calls: 0,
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

  const { data: run, error: runError } = await db.from("collection_runs").insert({ job: "extract", status: "running" }).select("id").single();
  if (runError) throw new Error(`collection_runs 기록 실패: ${runError.message}`);
  const runId = run.id;

  const notes: string[] = [];
  try {
    // A few more than the cap: a row can still drop out on the client-side check.
    const queue = (await loadQueue(db, now, limit * 2, log)).slice(0, limit);
    summary.candidates = queue.length;

    const elapsed = () => Date.now() - started;
    const deadline = AbortSignal.timeout(Math.max(1_000, deadlineMs - elapsed()));
    let stop: string | null = null;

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
      if (result.status === "extracted" || result.status === "failed" || result.status === "unsupported") summary.byStatus[result.status]++;

      const attempts = attemptsOf(row) + 1;
      const meta: ExtractionMetaRecord = { ...result.meta, attempts };
      const gaveUp = result.status === "failed" && attempts >= MAX_ATTEMPTS;
      if (result.status === "failed") {
        meta.last_error = result.meta.error ?? "알 수 없는 오류";
        if (gaveUp) meta.gave_up = true;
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
      if (gaveUp) summary.gaveUp++;
      const attemptNote = result.status === "failed" ? `, attempt ${attempts}/${MAX_ATTEMPTS}${gaveUp ? ", no more retries" : ""}` : "";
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
