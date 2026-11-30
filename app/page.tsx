import { getDataSource } from "@/lib/data";
import { TodayView } from "@/components/TodayView";
import { listBid } from "@/components/slim";

// 오늘 공고: the brief, the feed and the right rail. Matching runs in the
// browser against the viewer's workspace profile, so this page sends the open
// notices (trimmed for lists) and the pre-specs still taking comments.

const RAIL_PRESPECS = 3;

export default async function TodayPage() {
  const ds = await getDataSource();
  const [bids, prespecs] = await Promise.all([ds.listBids(), ds.listPrespecs()]);
  const now = new Date();
  const rail = prespecs
    .filter((p) => p.linkedBidIds.length === 0 && Date.parse(p.opinionCloseAt) >= now.getTime())
    .sort((a, b) => Date.parse(a.opinionCloseAt) - Date.parse(b.opinionCloseAt))
    .slice(0, RAIL_PRESPECS);

  return <TodayView bids={bids.map(listBid)} prespecs={rail} now={now.toISOString()} />;
}
