import Link from "next/link";
import { getDataSource } from "@/lib/data";
import { dDayLabel, formatWon, longToday, shortDate } from "@/lib/domain/format";
import { METHOD_SHORT, VERDICT_LABEL, matchAll } from "@/lib/domain/match";
import type { Verdict } from "@/lib/domain/types";

// 오늘 공고 — minimal version (foundation). The UI agent ports the full view
// (briefing, filters, deadline rail) from prototype/src/views/Today.tsx.

export default async function TodayPage() {
  const ds = await getDataSource();
  const [bids, { profile }] = await Promise.all([ds.listBids(), ds.getProfile()]);
  const matches = matchAll(bids, profile);
  const count = (v: Verdict) => matches.filter((m) => m.verdict === v).length;

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          {longToday()} 브리핑 {ds.mode === "demo" && <span className="demo-badge">가상 데이터</span>}
        </p>
        <h1 className="page__title">참여가능 공고 {count("go")}건</h1>
        <p className="page__lede">
          진행 중인 SW 공고 {matches.length}건을 {profile.companyName} 프로필과 대조했습니다. 확인필요 {count("check")}건, 참여불가{" "}
          {count("no")}건입니다.
        </p>
      </header>

      <h2 className="section__title section__title--first">공고 피드</h2>
      {matches.length === 0 ? (
        <div className="empty">
          <p className="empty__title">진행 중인 공고가 없어요</p>
          <p className="empty__text">새 공고가 수집되면 여기에 표시됩니다.</p>
        </div>
      ) : (
        <ul className="card-list">
          {matches.map(({ bid, verdict }) => (
            <li key={bid.id}>
              <article className={`bid-card bid-card--${verdict}`} aria-labelledby={`bid-title-${bid.id}`}>
                <p className="bid-card__top">
                  <span className={`chip chip--${verdict} chip--sm`}>{VERDICT_LABEL[verdict]}</span>{" "}
                  <span className="bid-card__date">
                    {dDayLabel(bid.closeAt)} · {shortDate(bid.closeAt)} 마감
                  </span>
                </p>
                <h3 className="bid-card__title" id={`bid-title-${bid.id}`}>
                  <Link href={`/bids/${bid.id}`}>{bid.title}</Link>
                </h3>
                <p className="bid-card__meta">
                  {bid.agency} · {METHOD_SHORT[bid.method]} · 추정 {formatWon(bid.estPrice)}
                </p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
