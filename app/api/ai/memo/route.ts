// POST /api/ai/memo { bidId, profile } → text/plain stream: the 검토 의견
// paragraph of the 입찰 참여 품의서, written by Claude from the notice loaded
// on the server. Signed-in users only; see lib/ai/route.ts.

import { aiRoute } from "@/lib/ai/route";

export const runtime = "nodejs";
// lib/ai/route.ts stops the stream at STREAM_DEADLINE_MS (100 s), inside this limit.
export const maxDuration = 120;

export const POST = aiRoute("memo");
