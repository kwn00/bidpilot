import "server-only";

// Shared wrapper for job route handlers run by Vercel Schedules.
//
// The jobs use *private function* targets (vercel.json "schedules" with
// "function", and the route declares the "schedule/v1beta" trigger under
// "functions"). Only Vercel's scheduler can invoke such a function, so there
// is no public URL and no CRON_SECRET to check. handleSchedule validates the
// dispatch headers and answers 400 to anything else (which matters in
// `next dev`, where the route is reachable).
//
// Usage in app/api/jobs/<job>/route.ts:
//   export const maxDuration = 300;
//   export const POST = scheduledJob("extract", async () => ({ ok: true, message: "…" }));
//
// A job that returns ok: false (or throws) makes the request fail, so the run
// shows as an error in the schedule's execution history. Function targets
// are not retried; the next scheduled run picks up where this one stopped.

import { handleSchedule, type ScheduleMetadata } from "@vercel/schedules";

export interface JobResult {
  ok: boolean;
  /** One line for the log and the error. Must not contain secrets. */
  message: string;
}

export function scheduledJob(job: string, run: (metadata: ScheduleMetadata) => Promise<JobResult>): (request: Request) => Promise<Response> {
  return handleSchedule(async (metadata) => {
    console.log(`[${job}] schedule "${metadata.name}" execution ${metadata.executionId} for ${metadata.scheduledAt.toISOString()}`);
    const result = await run(metadata);
    if (!result.ok) throw new Error(`[${job}] ${result.message}`);
  });
}
