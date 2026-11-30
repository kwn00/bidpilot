// Scheduled collection of 나라장터 notices (vercel.json schedule "g2b-collect").
// Private function target: only Vercel Schedules can call it (see lib/jobs/schedule.ts).
// Run it by hand with `vercel schedules invoke g2b-collect`, or locally with
// `npm run collect:once`.

import { describeSummary, runCollect } from "@/lib/g2b/collect";
import { scheduledJob } from "@/lib/jobs/schedule";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = scheduledJob("collect", async () => {
  const summary = await runCollect({ now: new Date() });
  return { ok: summary.status !== "error", message: describeSummary(summary) };
});
