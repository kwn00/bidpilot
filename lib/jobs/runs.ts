// collection_runs housekeeping shared by the collect and extract jobs.

import type { AdminClient } from "../supabase/admin";
import type { CollectionRunUpdate } from "../db/types";
import { alertJobFailure } from "./notify";
import { isCheckViolation, logOnce } from "./pg";

/** A run row still "running" after this long was cut off (the function limit is 5 minutes). */
export const STALE_RUN_MINUTES = 10;
export const STALE_RUN_NOTE = "시간 초과로 중단됨";

/**
 * Mark this job's run rows that are still "running" after STALE_RUN_MINUTES as
 * errors, so a run killed at the function limit does not stay "running" forever.
 * Returns how many were closed; a failure is logged and ignored.
 */
export async function expireStaleRuns(db: AdminClient, job: string, log: (line: string) => void): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_RUN_MINUTES * 60_000).toISOString();
  try {
    const { data, error } = await db
      .from("collection_runs")
      .update({ status: "error", error: STALE_RUN_NOTE, finished_at: new Date().toISOString() })
      .eq("job", job)
      .eq("status", "running")
      .lt("started_at", cutoff)
      .select("id");
    if (error) {
      log(`[${job}] could not close stale run rows: ${error.message}`);
      return 0;
    }
    const n = data?.length ?? 0;
    if (n > 0) {
      log(`[${job}] closed ${n} run row(s) left "running" for over ${STALE_RUN_MINUTES} minutes`);
      // A run killed at the function limit never reaches the job route's catch, so alert here.
      await alertJobFailure(job, `${STALE_RUN_NOTE}: 이전 실행이 ${STALE_RUN_MINUTES}분 안에 끝나지 않았어요(함수 시간 제한).`, { db });
    }
    return n;
  } catch (err) {
    log(`[${job}] could not close stale run rows: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

/**
 * Update one run row. A "warning" status that the database rejects (0004 not
 * applied: the check constraint allows only running/ok/error) is written as
 * "ok" with the same note instead, after one log line.
 */
export async function updateRun(db: AdminClient, id: number, update: CollectionRunUpdate, log: (line: string) => void): Promise<void> {
  let { error } = await db.from("collection_runs").update(update).eq("id", id);
  if (error && update.status === "warning" && isCheckViolation(error)) {
    logOnce("runs-warning-status", "[jobs] collection_runs does not accept status 'warning' yet (apply supabase/migrations/0004_feed_jobs_limits.sql); recording 'ok' with the note", log);
    ({ error } = await db.from("collection_runs").update({ ...update, status: "ok" }).eq("id", id));
  }
  if (error) log(`[jobs] collection_runs 갱신 실패: ${error.message}`);
}
