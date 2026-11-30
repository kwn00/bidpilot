// Scheduled eligibility extraction from notice attachments (vercel.json schedule "g2b-extract",
// a path target, every 30 minutes 07:00–22:30 KST; each run is time-budgeted).
// Public URL: every request must carry `authorization: Bearer <CRON_SECRET>`, which Vercel adds
// to scheduled requests when the CRON_SECRET env var is set (see lib/jobs/schedule.ts).
// Run it by hand with `vercel schedules invoke g2b-extract` (or Run Schedule in the dashboard).

import { describeExtract, runExtract } from "@/lib/extract/job";
import { scheduledJob } from "@/lib/jobs/schedule";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = scheduledJob("extract", "g2b-extract", async () => {
  const summary = await runExtract({ now: new Date() });
  return { ok: summary.status !== "error", message: describeExtract(summary) };
});
