import "server-only";

// The scheduled extraction run (vercel.json schedule "g2b-extract", 30 min
// after each collection).
//
// - Candidates: notices whose requirements_status is pending or api_only and
//   whose deadline is still ahead, oldest posted first, at most 12.
// - Up to 3 notices at a time, inside a 250 s budget (the function may run
//   300 s). The budget is also an abort signal for downloads and Claude calls;
//   a notice cut off by it is left as it was and the next run takes it.
// - Each result is written with the admin client, only if the row has not
//   changed since it was read (updated_at), so a collector refresh that
//   happened meanwhile is never overwritten with an older reading.
// - One collection_runs row per run (job = "extract"): fetched = candidates,
//   kept = notices finished, upserted = rows written.

import type { AdminClient } from "../supabase/admin";
import { adminConfigured, createAdminClient } from "../supabase/admin";
import type { CollectionRunUpdate } from "../db/types";
import { anthropicConfigured } from "./claude";
import { CANDIDATE_COLUMNS, extractNotice, type CandidateRow, type NoticeDeps, type NoticeResult } from "./notice";

export const EXTRACT_LIMIT = 12;
export const EXTRACT_BUDGET_MS = 250_000;
const CONCURRENCY = 3;
/** Do not start a notice with less time than this left. */
const MIN_TIME_FOR_NOTICE_MS = 45_000;
const RECENT_RUN_MINUTES = 6;

export interface ExtractOptions {
  now?: Date;
  limit?: number;
  budgetMs?: number;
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
  /** Claude calls made. */
  calls: number;
  note: string | null;
  durationMs: number;
}

export function describeExtract(s: ExtractSummary): string {
  if (s.status === "skipped") return `extract skipped: ${s.note ?? ""}`;
  const b = s.byStatus;
  return [
    `extract ${s.status}: ${s.candidates} candidates, ${s.processed} done (extracted ${b.extracted}, failed ${b.failed}, unsupported ${b.unsupported})`,
    `${s.written} written, ${s.conflicts} conflicts, ${s.deferred} deferred, ${s.calls} Claude calls, ${Math.round(s.durationMs / 1000)}s`,
    s.note ? `note: ${s.note}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

async function recentRun(db: AdminClient, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - RECENT_RUN_MINUTES * 60_000).toISOString();
  const { data, error } = await db.from("collection_runs").select("id").eq("job", "extract").eq("status", "running").gte("started_at", since).limit(1);
  if (error) throw new Error(`collection_runs 조회 실패: ${error.message}`);
  return (data?.length ?? 0) > 0;
}

export async function runExtract(options: ExtractOptions = {}): Promise<ExtractSummary> {
  const started = Date.now();
  const now = options.now ?? new Date();
  const log = options.log ?? ((line: string) => console.log(line));
  const limit = options.limit ?? EXTRACT_LIMIT;
  const budgetMs = options.budgetMs ?? EXTRACT_BUDGET_MS;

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
    const { data, error } = await db
      .from("bids")
      .select(CANDIDATE_COLUMNS)
      .in("requirements_status", ["pending", "api_only"])
      .gt("close_at", now.toISOString())
      .order("posted_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .limit(limit);
    if (error) throw new Error(`bids 조회 실패: ${error.message}`);
    const queue = [...((data ?? []) as unknown as CandidateRow[])];
    summary.candidates = queue.length;

    const deadline = AbortSignal.timeout(Math.max(1_000, budgetMs - (Date.now() - started)));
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
      const { data: written, error: writeError } = await db.from("bids").update(result.update).eq("id", row.id).eq("updated_at", row.updated_at).select("id");
      if (writeError) {
        notes.push(`${row.id} 저장 실패: ${writeError.message}`);
        return;
      }
      if (!written || written.length === 0) {
        summary.conflicts++;
        return;
      }
      summary.written++;
      log(`[extract] ${row.id}: ${result.status}${result.meta.error ? ` (${result.meta.error})` : ""}`);
    };

    const worker = async () => {
      for (;;) {
        if (stop || deadline.aborted) return;
        if (budgetMs - (Date.now() - started) < MIN_TIME_FOR_NOTICE_MS) return;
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
    const { error } = await db.from("collection_runs").update(update).eq("id", runId);
    if (error) console.error(`[extract] collection_runs 갱신 실패: ${error.message}`);
  }
  return done();
}
