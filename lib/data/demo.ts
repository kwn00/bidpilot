import "server-only";
import { DEMO_WATCHLIST, getDemoData } from "../demo";
import { CLOSED_GRACE_MS, LIST_LIMIT, type DataSource } from "./source";

// The fictional data set behind the same interface as live data, used when
// Supabase is not configured or has no notices yet. Nothing is saved: the
// viewer is always a visitor, the profile is the demo company, and the
// watchlist is the demo default.

/** `now` is injectable for tests; pages use the real clock. */
export function createDemoSource(now: () => Date = () => new Date()): DataSource {
  return {
    mode: "demo",
    async listBids() {
      const t = now();
      const from = t.getTime() - CLOSED_GRACE_MS;
      return getDemoData(t)
        .bids.filter((b) => !b.cancelled && Date.parse(b.closeAt) >= from)
        .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
        .slice(0, LIST_LIMIT);
    },
    async getBid(id) {
      return getDemoData(now()).bids.find((b) => b.id === id) ?? null;
    },
    async listPrespecs() {
      return getDemoData(now()).prespecs;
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
