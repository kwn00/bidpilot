import "server-only";
import { cache } from "react";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { isDemoBidId } from "../demo";
import { publicSupabaseEnv } from "../supabase/env";
import { demoSource } from "./demo";
import type { BidList, DataSource, WatchedBid } from "./source";

export type {
  BidList,
  DataMode,
  DataSource,
  LoadWatchedResult,
  SaveProfileResult,
  ToggleWatchResult,
  Viewer,
  WatchedBid,
  WatchState,
} from "./source";

/**
 * True when the public Supabase settings are present and well formed (the same
 * test every Supabase client uses, so a malformed URL means demo mode everywhere).
 */
export function supabaseConfigured(): boolean {
  return publicSupabaseEnv() !== null;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The live Supabase source for this request, or null when Supabase is not
 * configured. Unlike getDataSource() it never swaps in demo notices: the Claude
 * routes read notices through it, so a demo id there is simply not found.
 */
export const getLiveSource: () => Promise<DataSource | null> = cache(async () => {
  if (!supabaseConfigured()) return null;
  const { createSupabaseSource } = await import("./supabase");
  return createSupabaseSource();
});

/**
 * Watched ids from either data set: demo ids from the demo set, every other id
 * from Supabase when it is configured (else `missing`). The order is kept.
 * Throws when Supabase cannot be read.
 */
export async function watchedFromAnySource(ids: readonly string[], live?: DataSource | null): Promise<WatchedBid[]> {
  const demoIds = ids.filter((id) => isDemoBidId(id));
  const liveIds = ids.filter((id) => !isDemoBidId(id));
  const source = liveIds.length > 0 ? (live === undefined ? await getLiveSource() : live) : null;
  const [fromDemo, fromLive] = await Promise.all([
    demoSource.getWatchedBids(demoIds),
    source ? source.getWatchedBids(liveIds) : Promise.resolve([]),
  ]);
  const byId = new Map([...fromDemo, ...fromLive].map((w) => [w.id, w]));
  return ids.flatMap((id): WatchedBid[] => {
    const w = byId.get(id);
    if (w) return [w];
    // A live id with no Supabase to ask is missing; one a source left out was malformed.
    return source ? [] : [{ id, state: "missing", bid: null }];
  });
}

/** Reuse the list fetched to decide the mode, instead of querying twice. */
function withFirstList(live: DataSource, first: BidList): DataSource {
  let pending: BidList | null = first;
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
    getWatchedBids: (ids) => live.getWatchedBids(ids),
    getViewer: () => live.getViewer(),
    getProfile: () => live.getProfile(),
    getWatchlist: () => live.getWatchlist(),
    lastCollectedAt: () => live.lastCollectedAt(),
  };
}

/**
 * Demo notices with live accounts: used when Supabase is configured but has
 * no open notice to show (or the notice query failed). The viewer stays
 * signed in with their own profile and watchlist, and saving keeps working;
 * only the notices are fictional, labelled 가상 데이터 by `mode`.
 * A live id still opens from Supabase (e.g. from the watchlist).
 */
function withDemoNotices(live: DataSource): DataSource {
  return {
    mode: "demo",
    listBids: () => demoSource.listBids(),
    getBid: (id) => (isDemoBidId(id) ? demoSource.getBid(id) : live.getBid(id)),
    listPrespecs: () => demoSource.listPrespecs(),
    getWatchedBids: (ids) => watchedFromAnySource(ids, live),
    getViewer: () => live.getViewer(),
    getProfile: () => live.getProfile(),
    getWatchlist: () => live.getWatchlist(),
    lastCollectedAt: async () => null,
  };
}

async function selectSource(): Promise<DataSource> {
  // Everything on screen depends on the request (today's date, D-day, the
  // viewer), so never prerender at build time with a frozen clock.
  // Called outside try/catch on purpose: Next signals prerendering by throwing.
  await connection();
  if (!supabaseConfigured()) return demoSource;

  let live: DataSource | null;
  try {
    live = await getLiveSource();
  } catch (err) {
    unstable_rethrow(err);
    console.error("[data] Supabase client unavailable; showing demo data:", errorText(err));
    return demoSource;
  }
  if (!live) return demoSource;

  try {
    const first = await live.listBids();
    if (first.bids.length > 0) return withFirstList(live, first);
    console.warn("[data] no open live notices yet; showing demo notices with live accounts");
  } catch (err) {
    unstable_rethrow(err);
    console.error("[data] live notices unavailable; showing demo notices with live accounts:", errorText(err));
  }
  return withDemoNotices(live);
}

/**
 * The data source for this request: live Supabase data when it is configured
 * and has at least one open notice. Otherwise the notices come from the
 * fictional demo set, while a configured Supabase still serves the viewer,
 * their profile and their watchlist. Never throws for data problems in
 * choosing (logs and falls back). Memoized per request.
 */
export const getDataSource: () => Promise<DataSource> = cache(selectSource);
