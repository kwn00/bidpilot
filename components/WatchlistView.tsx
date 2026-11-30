"use client";

import { useMemo, useRef } from "react";
import Link from "next/link";
import { Bookmark } from "lucide-react";
import type { Bid } from "@/lib/domain/types";
import { matchEvery } from "@/lib/domain/match";
import { BidCard } from "./BidCard";
import { SignInHint } from "./account";
import { useWorkspace } from "./workspace";

export function WatchlistView({ bids }: { bids: Bid[] }) {
  const { profile, watchlist, toggleWatch } = useWorkspace();
  const listRef = useRef<HTMLUListElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const items = useMemo(() => {
    const ids = new Set(watchlist);
    return matchEvery(
      bids.filter((b) => ids.has(b.id)),
      profile,
    ).sort((a, b) => Date.parse(a.bid.closeAt) - Date.parse(b.bid.closeAt));
  }, [bids, watchlist, profile]);

  // Removing a card removes the focused button with it: move focus to the
  // next card's bookmark button, else the previous one, else the heading.
  const unwatch = (id: string) => {
    const idx = items.findIndex((m) => m.bid.id === id);
    toggleWatch(id);
    window.requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>(".watch-btn");
      const target = buttons && buttons.length ? buttons[Math.min(idx, buttons.length - 1)] : null;
      if (target) target.focus();
      else titleRef.current?.focus();
    });
  };

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">관심 공고</p>
        <h1 className="page__title" tabIndex={-1} ref={titleRef}>
          담아 둔 공고 {items.length}건
        </h1>
        <p className="page__lede">마감이 가까운 순서입니다. 공고 카드의 책갈피 버튼으로 담거나 뺄 수 있습니다.</p>
        <SignInHint />
      </header>
      {items.length === 0 ? (
        <div className="empty">
          <Bookmark aria-hidden="true" size={28} />
          <p className="empty__title">아직 담아 둔 공고가 없어요</p>
          <p className="empty__text">
            <Link href="/" className="link">
              오늘 공고
            </Link>
            에서 책갈피 버튼을 눌러 담아 보세요. 마감 후 하루가 지난 공고는 목록에서 빠집니다.
          </p>
        </div>
      ) : (
        <>
          <h2 className="sr-only">담아 둔 공고 목록</h2>
          <ul className="card-list" ref={listRef}>
            {items.map((m) => (
              <li key={m.bid.id}>
                <BidCard match={m} watched onToggleWatch={unwatch} companyName={profile.companyName} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
