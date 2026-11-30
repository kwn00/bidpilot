// The list rule for live notices, kept pure so it is unit-tested.
//
// 나라장터 publishes a 변경공고 or 취소공고 as a new 차수 (bid_ord) of the same
// 공고번호, and the collector stores every 차수 as its own row. A list must show
// one card per 공고번호, the latest 차수, so an amended notice does not appear
// twice and a cancelled one does not live on through its earlier 차수.

import type { Bid } from "../domain/types";
import { CLOSED_GRACE_MS, LIST_LIMIT } from "./source";

/** 차수 order: numeric when both are numbers ("000" < "001" < "010"), else text. */
function compareOrd(a: string, b: string): number {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y) && a.trim() !== "" && b.trim() !== "") return x - y;
  return a.localeCompare(b);
}

/**
 * The DataSource.listBids() contract applied to candidate rows: the latest
 * 차수 per 공고번호, without cancelled notices, closing no earlier than
 * now − 1 day, newest posted first, at most LIST_LIMIT.
 */
export function openBids(bids: readonly Bid[], now: Date): Bid[] {
  const latest = new Map<string, Bid>();
  for (const b of bids) {
    const cur = latest.get(b.no);
    if (!cur || compareOrd(b.ord, cur.ord) > 0) latest.set(b.no, b);
  }
  const from = now.getTime() - CLOSED_GRACE_MS;
  return [...latest.values()]
    .filter((b) => !b.cancelled && Date.parse(b.closeAt) >= from)
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt) || a.id.localeCompare(b.id))
    .slice(0, LIST_LIMIT);
}
