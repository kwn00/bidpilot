import "server-only";
import { cache } from "react";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { publicSupabaseEnv } from "../supabase/env";
import { demoSource } from "./demo";
import type { DataSource } from "./source";

export type { DataMode, DataSource, SaveProfileResult, ToggleWatchResult, Viewer } from "./source";

/**
 * True when the public Supabase settings are present and well formed (the same
 * test every Supabase client uses, so a malformed URL means demo mode everywhere).
 */
export function supabaseConfigured(): boolean {
  return publicSupabaseEnv() !== null;
}

/** Reuse the list fetched to decide the mode, instead of querying twice. */
function withFirstList(live: DataSource, first: Awaited<ReturnType<DataSource["listBids"]>>): DataSource {
  let pending: typeof first | null = first;
  return {
    mode: live.mode,
    listBids: () => {
      if (pending) {
        const list = pending;
        pending = null;
        return Promise.resolve(list);
      }
      return live.listBids();
    },
    getBid: (id) => live.getBid(id),
    listPrespecs: () => live.listPrespecs(),
    getViewer: () => live.getViewer(),
    getProfile: () => live.getProfile(),
    getWatchlist: () => live.getWatchlist(),
    lastCollectedAt: () => live.lastCollectedAt(),
  };
}

async function selectSource(): Promise<DataSource> {
  // Everything on screen depends on the request (today's date, D-day, the
  // viewer), so never prerender at build time with a frozen clock.
  // Called outside try/catch on purpose: Next signals prerendering by throwing.
  await connection();
  if (!supabaseConfigured()) return demoSource;
  try {
    const { createSupabaseSource } = await import("./supabase");
    const live = await createSupabaseSource();
    if (!live) return demoSource;
    const first = await live.listBids();
    if (first.length === 0) return demoSource;
    return withFirstList(live, first);
  } catch (err) {
    unstable_rethrow(err);
    console.error("[data] live data unavailable; showing demo data:", err instanceof Error ? err.message : String(err));
    return demoSource;
  }
}

/**
 * The data source for this request: live Supabase data when it is configured
 * and has at least one open notice, else the fictional demo set. Never throws
 * for data problems (logs and falls back). Memoized per request.
 */
export const getDataSource: () => Promise<DataSource> = cache(selectSource);
