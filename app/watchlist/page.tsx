import type { Metadata } from "next";
import Link from "next/link";
import { getDataSource } from "@/lib/data";
import { dDayLabel, shortDate } from "@/lib/domain/format";
import { VERDICT_LABEL, matchEvery } from "@/lib/domain/match";

// 관심 공고 — minimal version (foundation). The UI agent ports the full view
// from prototype/src/views/Lists.tsx (Watchlist).

export const metadata: Metadata = { title: "관심 공고" };

export default async function WatchlistPage() {
  const ds = await getDataSource();
  const [bids, { profile }, watchlist] = await Promise.all([ds.listBids(), ds.getProfile(), ds.getWatchlist()]);
  const items = matchEvery(
    bids.filter((b) => watchlist.includes(b.id)),
    profile,
  ).sort((a, b) => Date.parse(a.bid.closeAt) - Date.parse(b.bid.closeAt));

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">관심 공고</p>
        <h1 className="page__title">담아 둔 공고 {items.length}건</h1>
        <p className="page__lede">마감이 가까운 순서입니다.</p>
      </header>
      {items.length === 0 ? (
        <div className="empty">
          <p className="empty__title">아직 담아 둔 공고가 없어요</p>
          <p className="empty__text">
            <Link href="/" className="link">
              오늘 공고
            </Link>
            에서 책갈피 버튼을 눌러 담아 보세요.
          </p>
        </div>
      ) : (
        <ul className="card-list">
          {items.map(({ bid, verdict }) => (
            <li key={bid.id}>
              <article className={`bid-card bid-card--${verdict}`} aria-labelledby={`watch-title-${bid.id}`}>
                <p className="bid-card__top">
                  <span className={`chip chip--${verdict} chip--sm`}>{VERDICT_LABEL[verdict]}</span>{" "}
                  <span className="bid-card__date">
                    {dDayLabel(bid.closeAt)} · {shortDate(bid.closeAt)} 마감
                  </span>
                </p>
                <h2 className="bid-card__title" id={`watch-title-${bid.id}`}>
                  <Link href={`/bids/${bid.id}`}>{bid.title}</Link>
                </h2>
                <p className="bid-card__meta">{bid.agency}</p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
