import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import { getDataSource, type WatchedBid } from "@/lib/data";
import { WatchlistView } from "@/components/WatchlistView";

// 관심 공고. Each watched notice is read by its own id (not picked out of the
// open list), so one that closed, was cancelled or got a new 차수 still shows
// with its state. A signed-in viewer's list is read here; a visitor's lives in
// their browser, and the view asks for those ids itself (loadWatchedBids).

export const metadata: Metadata = { title: "관심 공고" };

export default async function WatchlistPage() {
  const ds = await getDataSource();
  const now = new Date().toISOString();
  const log = (what: string, err: unknown) =>
    console.error(`[watchlist] ${what} unavailable:`, err instanceof Error ? err.message.slice(0, 200) : String(err));

  // A failed read of the account's list must not look like an empty list.
  let ids: string[] | null = null;
  try {
    ids = await ds.getWatchlist();
  } catch (err) {
    unstable_rethrow(err);
    log("watchlist", err);
  }
  let initial: WatchedBid[] = [];
  if (ids && ids.length > 0) {
    try {
      initial = await ds.getWatchedBids(ids);
    } catch (err) {
      // The view asks again from the browser, with a retry button if that fails too.
      unstable_rethrow(err);
      log("watched notices", err);
    }
  }
  return <WatchlistView initial={initial} listFailed={ids === null} now={now} />;
}
