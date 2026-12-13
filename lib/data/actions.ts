"use server";

import { revalidatePath } from "next/cache";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";
import { toJson } from "../db/mappers";
import { isBidId } from "../domain/ids";
import type { Profile } from "../domain/types";
import { isDemoBidId } from "../demo";
import { createClient, type ServerClient } from "../supabase/server";
import { parseProfileInput } from "./profile-schema";
import { uniqueIds } from "./open-bids";
import { WATCH_LOOKUP_MAX, type LoadWatchedResult, type SaveProfileResult, type ToggleWatchResult } from "./source";

// Server actions the workspace calls (components/workspace.tsx). Each one
// authenticates on its own (render-time gating is not a security boundary),
// validates its input, and writes with the viewer's own session, so row level
// security also enforces that a user only ever touches their own rows.
// Results are short Korean sentences for the toast; details go to the log
// without personal data.

const SIGN_IN_TO_SAVE = "로그인하면 저장할 수 있어요.";
const SESSION_EXPIRED = "로그인이 만료됐어요. 다시 로그인한 뒤 저장해 주세요.";
const SAVE_FAILED = "프로필을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
const WATCH_FAILED = "관심 공고를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
const UNKNOWN_BID = "목록에 없는 공고라 관심 공고에 담지 못했어요. 새로고침한 뒤 다시 시도해 주세요.";
const DEMO_BID = "가상 데이터 공고는 계정의 관심 공고에 담을 수 없어요. 실데이터 공고가 보이면 그때 담아 주세요.";
const LOAD_WATCHED_FAILED = "관심 공고를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";

type Auth = { ok: true; supabase: ServerClient; userId: string } | { ok: false; error: string };

async function authenticate(): Promise<Auth> {
  const supabase = await createClient();
  if (!supabase) return { ok: false, error: SIGN_IN_TO_SAVE };
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    if (error && !isAuthSessionMissingError(error)) console.warn("[actions] getUser failed:", error.code ?? error.name);
    return { ok: false, error: error && !isAuthSessionMissingError(error) ? SESSION_EXPIRED : SIGN_IN_TO_SAVE };
  }
  return { ok: true, supabase, userId: data.user.id };
}

/** Saves the viewer's company profile (one row per user). */
export async function saveProfile(profile: Profile): Promise<SaveProfileResult> {
  const auth = await authenticate();
  if (!auth.ok) return auth;

  const parsed = parseProfileInput(profile);
  if (!parsed.ok) return parsed;

  const { error } = await auth.supabase
    .from("profiles")
    .upsert(
      { user_id: auth.userId, profile: toJson(parsed.profile), updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    );
  if (error) {
    console.error("[actions] saveProfile failed:", error.code ?? error.message);
    return { ok: false, error: SAVE_FAILED };
  }
  // The root layout seeds every page's workspace with the saved profile.
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Adds the notice to the viewer's watchlist, or removes it if it is already
 * there. Returns whether it is watched now.
 *
 * No revalidation: the workspace updates optimistically and settles on
 * `watching`, and the layout reads the watchlist fresh whenever it renders.
 * Revalidating would re-render the current page (up to LIST_LIMIT notices) on every click.
 */
export async function toggleWatch(bidId: string): Promise<ToggleWatchResult> {
  const auth = await authenticate();
  if (!auth.ok) return auth;
  if (!isBidId(bidId)) return { ok: false, error: UNKNOWN_BID };
  // Shown while live notices are unavailable; watchlist.bid_id references bids.
  if (isDemoBidId(bidId)) return { ok: false, error: DEMO_BID };

  const { supabase, userId } = auth;
  // Delete first: if a row went away, the notice was watched and now is not.
  const removed = await supabase.from("watchlist").delete().eq("user_id", userId).eq("bid_id", bidId).select("bid_id");
  if (removed.error) {
    console.error("[actions] toggleWatch delete failed:", removed.error.code ?? removed.error.message);
    return { ok: false, error: WATCH_FAILED };
  }
  if (removed.data.length > 0) return { ok: true, watching: false };

  const added = await supabase.from("watchlist").insert({ user_id: userId, bid_id: bidId });
  if (added.error) {
    // 23505: a concurrent request already added it. 23503: no such notice.
    if (added.error.code === "23505") return { ok: true, watching: true };
    if (added.error.code === "23503") return { ok: false, error: UNKNOWN_BID };
    console.error("[actions] toggleWatch insert failed:", added.error.code ?? added.error.message);
    return { ok: false, error: WATCH_FAILED };
  }
  return { ok: true, watching: true };
}

/**
 * The watched notices a visitor keeps in this browser (their ids live in
 * localStorage, so the page cannot read them on the server), as they stand
 * now. Notices are public, so no sign-in is needed; at most WATCH_LOOKUP_MAX
 * well-formed ids are looked up.
 */
export async function loadWatchedBids(ids: unknown): Promise<LoadWatchedResult> {
  if (!Array.isArray(ids)) return { ok: false, error: LOAD_WATCHED_FAILED };
  const wanted = uniqueIds(ids, isBidId, WATCH_LOOKUP_MAX);
  if (wanted.length === 0) return { ok: true, items: [] };
  try {
    const { watchedFromAnySource } = await import("./index");
    return { ok: true, items: await watchedFromAnySource(wanted) };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[actions] loadWatchedBids failed:", err instanceof Error ? err.message.slice(0, 200) : "unknown error");
    return { ok: false, error: LOAD_WATCHED_FAILED };
  }
}
