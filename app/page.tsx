import { getDataSource, listBidsOrNull } from "@/lib/data";
import { packBids } from "@/lib/data/wire";
import { TodayView } from "@/components/TodayView";
import { LoadFailed } from "@/components/LoadFailed";

// 오늘 공고: the brief, the feed and the right rail. Matching runs in the
// browser against the viewer's workspace profile, so this page sends the open
// notices (already trimmed for lists by listBids) and the pre-specs still
// taking comments. The source was chosen with a one-row probe; when the full
// list then fails, this page says so instead of switching to demo notices.

/** Open pre-specs handed to the rail, which shows the company's first (TodayView). */
const RAIL_POOL = 20;

export default async function TodayPage() {
  const ds = await getDataSource();
  const [list, prespecs] = await Promise.all([listBidsOrNull(ds, "today"), ds.listPrespecs()]);
  if (!list) {
    return (
      <LoadFailed
        eyebrow="오늘 공고"
        title="공고를 불러오지 못했어요"
        lede="공고 데이터에 잠시 연결하지 못했어요. 수집한 공고가 없어진 것은 아니니 잠시 뒤 다시 시도해 주세요."
        retryHref="/"
      />
    );
  }
  const { bids, truncated } = list;
  const now = new Date();
  const rail = prespecs
    .filter((p) => p.linkedBidIds.length === 0 && Date.parse(p.opinionCloseAt) >= now.getTime())
    .sort((a, b) => Date.parse(a.opinionCloseAt) - Date.parse(b.opinionCloseAt))
    .slice(0, RAIL_POOL);

  // The callout names how many notices arrived: LIST_LIMIT, or fewer when the
  // Supabase API's Max rows is set lower.
  return (
    <TodayView bids={packBids(bids)} prespecs={rail} now={now.toISOString()} truncatedAt={truncated ? bids.length : undefined} />
  );
}
