import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { WatchlistView } from "@/components/WatchlistView";
import { listBid } from "@/components/slim";

// 관심 공고. A visitor's watchlist lives in their browser, so the page sends
// the listed notices and the client keeps the watched ones.

export const metadata: Metadata = { title: "관심 공고" };

export default async function WatchlistPage() {
  const ds = await getDataSource();
  const bids = await ds.listBids();
  return <WatchlistView bids={bids.map(listBid)} />;
}
