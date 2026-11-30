import "server-only";
import { isBidId } from "../domain/ids";
import { DEMO_WATCHLIST, getDemoData } from "../demo";
import { latestByNo, openBids, resolveWatched, uniqueIds } from "./open-bids";
import { WATCH_LOOKUP_MAX, type DataSource } from "./source";

// The fictional data set behind the same interface as live data, used when
// Supabase is not configured or has no notices to show. Nothing is saved: the
// viewer is always a visitor, the profile is the demo company, and the
// watchlist is the demo default. lib/data/index.ts can pair these notice
// reads with live accounts (see withDemoNotices there).

/** `now` is injectable for tests; pages use the real clock. */
export function createDemoSource(now: () => Date = () => new Date()): DataSource {
  return {
    mode: "demo",
    async listBids() {
      const t = now();
      return openBids(getDemoData(t).bids, t);
    },
    async hasOpenBids() {
      const t = now();
      return openBids(getDemoData(t).bids, t, 1).bids.length > 0;
    },
    async getBid(id) {
      return getDemoData(now()).bids.find((b) => b.id === id) ?? null;
    },
    async listPrespecs() {
      return getDemoData(now()).prespecs;
    },
    async getWatchedBids(ids) {
      const t = now();
      const { bids } = getDemoData(t);
      return resolveWatched(uniqueIds(ids, isBidId, WATCH_LOOKUP_MAX), bids, latestByNo(bids), t);
    },
    async getViewer() {
      return { userId: null, email: null };
    },
    async getProfile() {
      return { profile: getDemoData(now()).profile, customized: false };
    },
    async getWatchlist() {
      return [...DEMO_WATCHLIST];
    },
    async lastCollectedAt() {
      return null;
    },
  };
}

export const demoSource: DataSource = createDemoSource();
