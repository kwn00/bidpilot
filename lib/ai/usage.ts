import "server-only";

// Daily limits for the Claude writing routes, stored in public.ai_usage
// through consume_ai_call(): a per-user limit (0003_ai_usage.sql) and a
// service-wide cap on the calls of all users together (0004_feed_jobs_limits.sql),
// since anyone can sign up. The call is counted before the model runs, so an
// aborted or failed generation still counts: the limits bound spend, not
// successful drafts.
//
// Accounts younger than NEW_ACCOUNT_DAYS get a smaller per-user limit
// (BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT), so while sign-ups are open a handful
// of throwaway accounts cannot use up the service-wide cap for everyone. The
// age comes from the Auth user (created_at) the route already verified.
//
// Fails closed: without the service-role client or the migrations, the
// routes answer 503 rather than spend credit without a limit. The one
// fallback: while 0004 is not applied, the 0003 function (per-user limit
// only) is used, and that is logged once.

import { isoLocal } from "../domain/format";
import { adminConfigured, createAdminClient } from "../supabase/admin";

export const DEFAULT_DAILY_LIMIT = 20;
export const DEFAULT_GLOBAL_DAILY_LIMIT = 200;
export const DEFAULT_NEW_ACCOUNT_DAILY_LIMIT = 5;
/** An account counts as new for this many days after it was created. */
export const NEW_ACCOUNT_DAYS = 7;
const DAY_MS = 86_400_000;

/** BIDPILOT_AI_DAILY_LIMIT: Claude calls per user per KST day (1-1000, default 20). */
export function dailyLimit(env: { [key: string]: string | undefined } = process.env): number {
  const n = Number(env.BIDPILOT_AI_DAILY_LIMIT);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : DEFAULT_DAILY_LIMIT;
}

/** BIDPILOT_AI_GLOBAL_DAILY_LIMIT: Claude calls of all users together per KST day (1-100000, default 200). */
export function globalDailyLimit(env: { [key: string]: string | undefined } = process.env): number {
  const raw = env.BIDPILOT_AI_GLOBAL_DAILY_LIMIT?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : DEFAULT_GLOBAL_DAILY_LIMIT;
}

/**
 * BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT: Claude calls per day for an account
 * younger than NEW_ACCOUNT_DAYS (1-1000, default 5), never above the regular
 * per-user limit.
 */
export function newAccountDailyLimit(env: { [key: string]: string | undefined } = process.env): number {
  const raw = env.BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT?.trim();
  const n = raw ? Number(raw) : NaN;
  const own = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : DEFAULT_NEW_ACCOUNT_DAILY_LIMIT;
  return Math.min(own, dailyLimit(env));
}

/** The signed-in user the call is counted for. */
export interface QuotaUser {
  id: string;
  /** Auth's created_at (ISO). Missing or unreadable counts as a new account. */
  createdAt?: string | null;
}

/** Whether the account is younger than NEW_ACCOUNT_DAYS at `now`. */
export function isNewAccount(createdAt: string | null | undefined, now: Date): boolean {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isNaN(t)) return true;
  return now.getTime() - t < NEW_ACCOUNT_DAYS * DAY_MS;
}

/**
 * `limit`: this user's daily limit used up (`newAccount` when it was the
 * smaller limit of a new account). `global`: the service-wide cap for today
 * is reached. `unavailable`: the limits could not be checked.
 */
export type QuotaResult =
  | { ok: true; used: number; limit: number }
  | { ok: false; reason: "limit"; limit: number; newAccount?: true }
  | { ok: false; reason: "global" | "unavailable"; limit: number };

export type ConsumeArgs = { p_user: string; p_day: string; p_limit: number; p_global_limit?: number };

export type ConsumeFn = (
  args: ConsumeArgs,
) => Promise<{ data: number | null; error: { code?: string; message: string } | null }>;

function defaultConsume(): ConsumeFn | null {
  if (!adminConfigured()) return null;
  const db = createAdminClient();
  return async (args) => {
    const { data, error } = await db.rpc("consume_ai_call", args);
    return { data: data ?? null, error };
  };
}

/**
 * PostgREST PGRST202 (no function matches these named arguments) or Postgres
 * 42883: the database still has the 0003 consume_ai_call without p_global_limit.
 */
function isSignatureMismatch(error: { code?: string; message: string }): boolean {
  if (error.code === "PGRST202" || error.code === "42883") return true;
  return /p_global_limit/.test(error.message) && /could not find|does not exist/i.test(error.message);
}

let oldFunctionLogged = false;

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 200) : "unknown error");

/**
 * Count one call for `user` today (Asia/Seoul), unless the user's limit or
 * the service-wide cap for today is used up. A new account's limit is the
 * smaller new-account one; consume_ai_call takes it as p_limit, so no SQL
 * change is needed and the count it keeps is the same row.
 */
export async function consumeAiCall(
  user: QuotaUser,
  now: Date = new Date(),
  consume: ConsumeFn | null = defaultConsume(),
): Promise<QuotaResult> {
  const regular = dailyLimit();
  const smaller = isNewAccount(user.createdAt, now) ? newAccountDailyLimit() : regular;
  // `reduced`: the new-account limit applies and is below the regular one.
  const reduced = smaller < regular;
  const limit = reduced ? smaller : regular;
  const globalLimit = globalDailyLimit();
  if (!consume) {
    console.error("[ai] daily limit unavailable: SUPABASE_SECRET_KEY is not set");
    return { ok: false, reason: "unavailable", limit };
  }
  const base = { p_user: user.id, p_day: isoLocal(now), p_limit: limit };
  try {
    let { data, error } = await consume({ ...base, p_global_limit: globalLimit });
    if (error && isSignatureMismatch(error)) {
      if (!oldFunctionLogged) {
        oldFunctionLogged = true;
        console.warn(
          "[ai] consume_ai_call has no service-wide cap yet (apply supabase/migrations/0004_feed_jobs_limits.sql); only the per-user limit applies:",
          error.code ?? error.message.slice(0, 200),
        );
      }
      ({ data, error } = await consume(base));
    }
    if (error) {
      console.error(`[ai] daily limit unavailable: ${error.message.slice(0, 200)}`);
      return { ok: false, reason: "unavailable", limit };
    }
    if (data === null) {
      return reduced ? { ok: false, reason: "limit", limit, newAccount: true } : { ok: false, reason: "limit", limit };
    }
    if (data < 0) return { ok: false, reason: "global", limit: globalLimit };
    return { ok: true, used: data, limit };
  } catch (err) {
    console.error(`[ai] daily limit unavailable: ${errorText(err)}`);
    return { ok: false, reason: "unavailable", limit };
  }
}
