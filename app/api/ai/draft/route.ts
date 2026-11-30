// POST /api/ai/draft { bidId, profile } → text/plain stream: 제안서 목차 (협상)
// or 준비 목록 (적격심사, 기타) in Korean Markdown, written by Claude from the
// notice loaded on the server. Signed-in users only; see lib/ai/route.ts.

import { aiRoute } from "@/lib/ai/route";

export const runtime = "nodejs";
// lib/ai/route.ts stops the stream at STREAM_DEADLINE_MS (100 s), inside this limit.
export const maxDuration = 120;

export const POST = aiRoute("draft");
