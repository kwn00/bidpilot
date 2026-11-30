import "server-only";

// Per-user daily limit for the Claude writing routes, stored in
// public.ai_usage through consume_ai_call() (0003_ai_usage.sql). The call
// is counted before the model runs, so an aborted or failed generation
// still counts: the limit bounds spend, not successful drafts.
//
// Fails closed: without the service-role client or the migration, the
// routes answer 503 rather than spend credit without a limit.

import { isoLocal } from "../domain/format";
import { adminConfigured, createAdminClient } from "../supabase/admin";

export const DEFAULT_DAILY_LIMIT = 20;

export function dailyLimit(env: { [key: string]: string | undefined } = process.env): number {
  const n = Number(env.BIDPILOT_AI_DAILY_LIMIT);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : DEFAULT_DAILY_LIMIT;
}

export type QuotaResult = { ok: true; used: number; limit: number } | { ok: false; reason: "limit" | "unavailable"; limit: number };

export type ConsumeFn = (args: { p_user: string; p_day: string; p_limit: number }) => Promise<{ data: number | null; error: { message: string } | null }>;

function defaultConsume(): ConsumeFn | null {
  if (!adminConfigured()) return null;
  const db = createAdminClient();
  return async (args) => {
    const { data, error } = await db.rpc("consume_ai_call", args);
    return { data: data ?? null, error };
  };
}

/** Count one call for `userId` today (Asia/Seoul), unless today's limit is used up. */
export async function consumeAiCall(userId: string, now: Date = new Date(), consume: ConsumeFn | null = defaultConsume()): Promise<QuotaResult> {
  const limit = dailyLimit();
  if (!consume) {
    console.error("[ai] daily limit unavailable: SUPABASE_SECRET_KEY is not set");
    return { ok: false, reason: "unavailable", limit };
  }
  try {
    const { data, error } = await consume({ p_user: userId, p_day: isoLocal(now), p_limit: limit });
    if (error) {
      console.error(`[ai] daily limit unavailable: ${error.message.slice(0, 200)}`);
      return { ok: false, reason: "unavailable", limit };
    }
    if (data === null) return { ok: false, reason: "limit", limit };
    return { ok: true, used: data, limit };
  } catch (err) {
    console.error(`[ai] daily limit unavailable: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
    return { ok: false, reason: "unavailable", limit };
  }
}
