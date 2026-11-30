import { useRef } from "react";
import { Bookmark } from "lucide-react";
import type { MatchResult } from "../engine/types";
import { DEMO_PRESPECS } from "../data/demo";
import { BidCard, PrespecItem } from "../components/BidCard";
import { DemoBadge } from "../components/primitives";

export function Prespecs() {
  const active = DEMO_PRESPECS.filter((p) => p.expectedNoticeOffset >= 0).sort((a, b) => a.opinionOffset - b.opinionOffset);
  const done = DEMO_PRESPECS.filter((p) => p.expectedNoticeOffset < 0);
  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          사전규격 공개 <DemoBadge />
        </p>
        <h1 className="page__title">공고 전에 먼저 보는 사업</h1>
        <p className="page__lede">
          발주기관이 본공고 전에 규격을 공개한 SW 사업입니다. 의견 마감 전에 과업 범위와 자격 조건을 확인하면 제안 준비를 1~2주 앞당길 수 있습니다.
        </p>
      </header>
      <h2 className="section__title section__title--first">의견 접수 중 {active.length}건</h2>
      <ul className="grid-list">
        {active.map((p) => (
          <li key={p.id}>
            <PrespecItem p={p} />
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <>
          <h2 className="section__title section__title--sub">본공고로 전환된 사전규격</h2>
          <ul className="grid-list">
            {done.map((p) => (
              <li key={p.id}>
                <PrespecItem p={p} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function Watchlist({
  matches,
  watchlist,
  onToggleWatch,
  companyName,
}: {
  matches: MatchResult[];
  watchlist: string[];
  onToggleWatch: (id: string) => void;
  companyName: string;
}) {
  const items = matches.filter((m) => watchlist.includes(m.bid.id)).sort((a, b) => a.bid.closeOffset - b.bid.closeOffset);
  const listRef = useRef<HTMLUListElement>(null);
  // Removing a card removes the focused button with it: move focus to the
  // next card's bookmark button, else the previous one, else the heading.
  const unwatch = (id: string) => {
    const idx = items.findIndex((m) => m.bid.id === id);
    onToggleWatch(id);
    window.requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>(".watch-btn");
      const target = buttons?.[Math.min(idx, (buttons?.length ?? 1) - 1)];
      if (target) target.focus();
      else document.querySelector<HTMLElement>(".page__title")?.focus();
    });
  };
  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">관심 공고</p>
        <h1 className="page__title" tabIndex={-1}>
          담아 둔 공고 {items.length}건
        </h1>
        <p className="page__lede">마감이 가까운 순서입니다. 공고 카드의 책갈피 버튼으로 담거나 뺄 수 있습니다.</p>
      </header>
      {items.length === 0 ? (
        <div className="empty">
          <Bookmark aria-hidden="true" size={28} />
          <p className="empty__title">아직 담아 둔 공고가 없어요</p>
          <p className="empty__text">
            <a href="#today" className="link">
              오늘 공고
            </a>
            에서 책갈피 버튼을 눌러 담아 보세요.
          </p>
        </div>
      ) : (
        <>
        <h2 className="sr-only">담아 둔 공고 목록</h2>
        <ul className="card-list" ref={listRef}>
          {items.map((m) => (
            <li key={m.bid.id}>
              <BidCard match={m} watched onToggleWatch={unwatch} companyName={companyName} />
            </li>
          ))}
        </ul>
        </>
      )}
    </div>
  );
}
