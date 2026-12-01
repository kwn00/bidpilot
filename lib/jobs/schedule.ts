import "server-only";

// Shared wrapper for job route handlers run by Vercel Schedules.
//
// The jobs are *path* targets (vercel.json "schedules" with "path"): Vercel's
// scheduler sends a POST to the public route with the schedule dispatch
// headers (ce-*) and, because CRON_SECRET is set on the project, the legacy
// cron header `authorization: Bearer <CRON_SECRET>`. The URL is public, so
// every request is checked here, in this order:
//
//   1. CRON_SECRET unset           → 503, logs "[jobs] CRON_SECRET is not set" once (fails closed)
//   2. authorization mismatch      → 401, no body (constant-time comparison)
//   3. not a schedule dispatch     → 400 (handleSchedule)
//   4. schedule name not this job's → 400 (e.g. g2b-extract sent to /api/jobs/collect)
//   5. occurrence too old          → 200 without running, one log line: scheduledAt is more than
//                                    STALE_OCCURRENCE_MINUTES ago, i.e. a backlog the scheduler
//                                    delivers after an outage (every unexpired occurrence comes,
//                                    possibly all at once); the newest one, or the next, runs
//   6. execution already claimed   → 200 without running (Vercel may deliver an occurrence twice;
//                                    job_claims holds one row per (job, execution id))
//   7. run the job                 → 200, or 500 when the job reports ok: false or throws, so the
//                                    run shows as failed in the schedule's execution history.
//                                    A failure also posts to Discord (lib/jobs/notify.ts), and the
//                                    first run after a deploy posts a one-line "connected" note.
//
// Step 5 and manual runs: @vercel/schedules (0.0.3) documents scheduledAt only as the
// occurrence's nominal time without jitter (header ce-vssscheduledat) and says nothing about
// what a dashboard "Run Schedule" or `vercel schedules invoke` sends. An invoke has no nominal
// occurrence, so this assumes it carries the time of the invoke and therefore always runs. If
// an invoke is ever skipped as too old, the log line shows its scheduledAt;
// `npm run collect:once` runs a collection without the scheduler.
// STALE_OCCURRENCE_MINUTES (20) is above Hobby's 15-minute jitter plus start-up time and below
// the shortest gap between occurrences of either schedule (30 minutes), so at most one
// occurrence of a backlog is young enough to run.
//
// The claim is skipped (the job runs anyway, after one log line) when the
// job_claims table is missing because 0004_feed_jobs_limits.sql is not
// applied yet, or when the database cannot be reached. Different occurrences
// (a manual run during a scheduled one) each claim their own execution id;
// both jobs refuse to start while another run of theirs is in progress
// (collection_runs; atomic with 0004's collection_runs_one_running_idx).
// A failed run is not re-run for the same execution; the next scheduled run
// picks up where it stopped.
//
// Usage in app/api/jobs/<job>/route.ts:
//   export const maxDuration = 300;
//   export const POST = scheduledJob("extract", "g2b-extract", async () => ({ ok: true, message: "…" }));
//
// scripts/collect-once.ts calls runCollect directly and needs no CRON_SECRET.

import { createHash, timingSafeEqual } from "node:crypto";
import { handleSchedule, type ScheduleMetadata } from "@vercel/schedules";
import { adminConfigured, createAdminClient, type AdminClient } from "../supabase/admin";
import { alertJobFailure, announceDeployment } from "./notify";
import { isMissingRelation, logOnce } from "./pg";

export interface JobResult {
  ok: boolean;
  /** One line for the log and the error. Must not contain secrets. */
  message: string;
}

export interface ScheduledJobOptions {
  /** The service-role client for the claim; null skips the claim. Injected for tests. */
  db?: () => AdminClient | null;
  log?: (line: string) => void;
  /** The clock (epoch ms) for the staleness check. Injected for tests. */
  now?: () => number;
}

/** An occurrence delivered more than this long after its scheduledAt is skipped (a backlog). */
export const STALE_OCCURRENCE_MINUTES = 20;

/** Minutes between the occurrence's nominal time and `nowMs` (negative when it is in the future). */
export function occurrenceAgeMinutes(metadata: Pick<ScheduleMetadata, "scheduledAt">, nowMs: number): number {
  return (nowMs - metadata.scheduledAt.getTime()) / 60_000;
}

/** Equal strings, compared in constant time whatever their lengths (both sides are hashed first). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

/** 503 / 401 for a request that does not carry this project's CRON_SECRET, else null. */
export function rejectUnauthorized(request: Request): Response | null {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secret.trim()) {
    logOnce("cron-secret-missing", "[jobs] CRON_SECRET is not set", (l) => console.error(l));
    return new Response(null, { status: 503 });
  }
  const given = request.headers.get("authorization") ?? "";
  if (!safeEqual(given, `Bearer ${secret}`)) return new Response(null, { status: 401 });
  return null;
}

export type ClaimOutcome = "claimed" | "duplicate" | "unchecked";

/** Insert (job, execution id) into job_claims; "duplicate" when the row was already there. */
export async function claimExecution(db: AdminClient | null, job: string, metadata: ScheduleMetadata, log: (line: string) => void): Promise<ClaimOutcome> {
  if (!db) return "unchecked";
  try {
    const { data, error } = await db
      .from("job_claims")
      .upsert({ job, execution_id: metadata.executionId, schedule_name: metadata.name }, { onConflict: "job,execution_id", ignoreDuplicates: true })
      .select("job");
    if (error) {
      if (isMissingRelation(error)) {
        logOnce("job-claims-missing", "[jobs] job_claims table not found (apply supabase/migrations/0004_feed_jobs_limits.sql); running without the duplicate check", log);
      } else {
        log(`[jobs] ${job}: could not claim execution ${metadata.executionId} (${error.code ?? error.message}); running without the duplicate check`);
      }
      return "unchecked";
    }
    return data && data.length > 0 ? "claimed" : "duplicate";
  } catch (err) {
    log(`[jobs] ${job}: could not claim execution ${metadata.executionId} (${err instanceof Error ? err.message : String(err)}); running without the duplicate check`);
    return "unchecked";
  }
}

/** The admin client for alert dedupe, or null when it cannot be created. */
function safeDb(getDb: () => AdminClient | null): AdminClient | null {
  try {
    return getDb();
  } catch {
    return null;
  }
}

class WrongScheduleError extends Error {}
class JobFailedError extends Error {}

export function scheduledJob(
  job: string,
  scheduleName: string,
  run: (metadata: ScheduleMetadata) => Promise<JobResult>,
  options: ScheduledJobOptions = {},
): (request: Request) => Promise<Response> {
  const log = options.log ?? ((line: string) => console.log(line));
  const getDb = options.db ?? (() => (adminConfigured() ? createAdminClient() : null));
  const now = options.now ?? (() => Date.now());

  const dispatch = handleSchedule(async (metadata) => {
    if (metadata.name !== scheduleName) throw new WrongScheduleError(metadata.name);
    const age = occurrenceAgeMinutes(metadata, now());
    if (age > STALE_OCCURRENCE_MINUTES) {
      log(
        `[${job}] skipped execution ${metadata.executionId} of "${metadata.name}": scheduled for ${metadata.scheduledAt.toISOString()}, ` +
          `${Math.round(age)} minutes ago (over ${STALE_OCCURRENCE_MINUTES}; a backlog after an outage). A newer occurrence runs instead.`,
      );
      return;
    }
    const claim = await claimExecution(getDb(), job, metadata, log);
    if (claim === "duplicate") {
      log(`[${job}] execution ${metadata.executionId} of "${metadata.name}" was already claimed; skipping the duplicate delivery`);
      return;
    }
    log(`[${job}] schedule "${metadata.name}" execution ${metadata.executionId} for ${metadata.scheduledAt.toISOString()}`);
    await announceDeployment({ db: safeDb(getDb) });
    const result = await run(metadata);
    if (!result.ok) throw new JobFailedError(result.message);
  });

  return async (request: Request) => {
    const rejected = rejectUnauthorized(request);
    if (rejected) return rejected;
    try {
      return await dispatch(request);
    } catch (err) {
      if (err instanceof WrongScheduleError) {
        return Response.json({ error: `this route runs the "${scheduleName}" schedule` }, { status: 400 });
      }
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[${job}] ${err instanceof JobFailedError ? "" : "failed: "}${message}`);
      // Discord (lib/jobs/notify.ts): once per kind of failure per few hours; never throws.
      await alertJobFailure(job, message, { db: safeDb(getDb) });
      return Response.json({ error: err instanceof JobFailedError ? message : `${job} failed` }, { status: 500 });
    }
  };
}
