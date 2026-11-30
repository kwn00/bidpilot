// Scheduled eligibility extraction from notice attachments (vercel.json
// schedule "g2b-extract", 30 minutes after each collection).
// Private function target: only Vercel Schedules can call it (see lib/jobs/schedule.ts).
// Run it by hand with `vercel schedules invoke g2b-extract`.

import { describeExtract, runExtract } from "@/lib/extract/job";
import { scheduledJob } from "@/lib/jobs/schedule";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = scheduledJob("extract", async () => {
  const summary = await runExtract({ now: new Date() });
  return { ok: summary.status !== "error", message: describeExtract(summary) };
});
