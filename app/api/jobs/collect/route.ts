// Scheduled collection of 나라장터 notices (vercel.json schedule "g2b-collect", a path target).
// Public URL: every request must carry `authorization: Bearer <CRON_SECRET>`, which Vercel adds
// to scheduled requests when the CRON_SECRET env var is set (see lib/jobs/schedule.ts).
// Run it by hand with `vercel schedules invoke g2b-collect` (or Run Schedule in the dashboard),
// or locally with `npm run collect:once` (no CRON_SECRET needed).

import { describeSummary, runCollect } from "@/lib/g2b/collect";
import { scheduledJob } from "@/lib/jobs/schedule";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = scheduledJob("collect", "g2b-collect", async () => {
  const summary = await runCollect({ now: new Date() });
  // "warning": e.g. no notices registered over weekday business hours; fail the execution so it shows.
  return { ok: summary.status !== "error" && summary.status !== "warning", message: describeSummary(summary) };
});
