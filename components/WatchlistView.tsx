"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, Bookmark, BookmarkCheck } from "lucide-react";
import type { WatchedBid, WatchState } from "@/lib/data/source";
import { loadWatchedBids } from "@/lib/data/actions";
import { matchEvery } from "@/lib/domain/match";
import { shortDate } from "@/lib/domain/format";
import { BidCard } from "./BidCard";
import { SignInHint } from "./account";
import { useAppInfo } from "./app-context";
import { useWorkspace } from "./workspace";

// 관심 공고. The workspace's watchlist (account or browser) decides which ids
// are listed; each one is shown with its state as of now. The server sends the
// signed-in viewer's notices; ids it did not send (a visitor's browser list, a
// notice watched in another tab) are fetched with the loadWatchedBids action.

type Changed = Exclude<WatchState, "open">;

const CHANGED: { [K in Changed]: { tag: string; note: string } } = {
  superseded: { tag: "새 차수로 대체됨", note: "변경공고로 새 차수가 나왔어요. 바뀐 일정과 참가자격은 새 차수에서 확인하세요." },
  closed: { tag: "마감", note: "입찰이 마감된 공고예요." },
  cancelled: { tag: "취소", note: "발주기관이 취소한 공고예요." },
  missing: { tag: "찾을 수 없음", note: "공고 정보를 찾지 못했어요. 필요 없으면 목록에서 빼 주세요." },
};

const CHANGED_ORDER: { [K in Changed]: number } = { superseded: 0, closed: 1, cancelled: 2, missing: 3 };

const closeMs = (w: WatchedBid) => (w.bid ? Date.parse(w.bid.closeAt) : 0) || 0;

export function WatchlistView({ initial, listFailed, now }: { initial: WatchedBid[]; listFailed: boolean; now: string }) {
  const { profile, watchlist, toggleWatch, store } = useWorkspace();
  // While the pages show demo notices, this list can hold live ones too (a
  // live id still opens from Supabase), so each card says where it is from.
  const { mode } = useAppInfo();
  const listRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const nowDate = useMemo(() => new Date(now), [now]);

  // What the server sent wins over what this view fetched itself.
  const [fetched, setFetched] = useState<ReadonlyMap<string, WatchedBid>>(() => new Map());
  const known = useMemo(() => {
    const m = new Map(fetched);
    for (const w of initial) m.set(w.id, w);
    return m;
  }, [initial, fetched]);

  const ready = store !== "loading";
  const missingKey = ready ? watchlist.filter((id) => !known.has(id)).join("\n") : "";
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const loading = missingKey !== "" && failedKey !== missingKey;

  useEffect(() => {
    if (!missingKey || failedKey === missingKey) return;
    let current = true;
    loadWatchedBids(missingKey.split("\n")).then(
      (r) => {
        if (!current) return;
        if (!r.ok) {
          setFailedKey(missingKey);
          return;
        }
        setFetched((prev) => {
          const next = new Map(prev);
          for (const w of r.items) next.set(w.id, w);
          // An id the server could not even look up (malformed) must not stay "loading".
          for (const id of missingKey.split("\n")) if (!next.has(id)) next.set(id, { id, state: "missing", bid: null });
          return next;
        });
      },
      () => {
        if (current) setFailedKey(missingKey);
      },
    );
    return () => {
      current = false;
    };
  }, [missingKey, failedKey]);

  const items = useMemo(() => watchlist.flatMap((id) => known.get(id) ?? []), [watchlist, known]);
  const open = useMemo(
    () =>
      matchEvery(
        items.flatMap((w) => (w.state === "open" && w.bid ? [w.bid] : [])),
        profile,
        nowDate,
      ).sort((a, b) => Date.parse(a.bid.closeAt) - Date.parse(b.bid.closeAt)),
    [items, profile, nowDate],
  );
  const changed = useMemo(
    () =>
      items
        .filter((w): w is WatchedBid & { state: Changed } => w.state !== "open")
        .sort((a, b) => CHANGED_ORDER[a.state] - CHANGED_ORDER[b.state] || closeMs(b) - closeMs(a)),
    [items],
  );

  // Removing a card removes the focused button with it: move focus to the
  // next card's bookmark button, else the previous one, else the heading.
  const unwatch = (id: string) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>(".watch-btn") ?? [])];
    const idx = buttons.findIndex((b) => b.dataset.id === id);
    toggleWatch(id);
    window.requestAnimationFrame(() => {
      const left = listRef.current?.querySelectorAll<HTMLButtonElement>(".watch-btn");
      const target = left && left.length ? left[Math.min(Math.max(idx, 0), left.length - 1)] : null;
      if (target) target.focus();
      else titleRef.current?.focus();
    });
  };

  const pendingCount = missingKey ? missingKey.split("\n").length : 0;
  const both = open.length > 0 && changed.length > 0;

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">관심 공고</p>
        <h1 className="page__title" tabIndex={-1} ref={titleRef}>
          {ready ? `담아 둔 공고 ${watchlist.length}건` : "담아 둔 공고"}
        </h1>
        <p className="page__lede">
          진행 중인 공고는 마감이 가까운 순서입니다. 마감되거나 취소된 공고도 직접 뺄 때까지 남아 있어요. 공고 카드의 책갈피 버튼으로 담거나 뺄 수 있습니다.
        </p>
        <SignInHint />
      </header>

      {!ready ? (
        <p className="watched__status" role="status">
          관심 공고를 불러오는 중이에요.
        </p>
      ) : listFailed && watchlist.length === 0 ? (
        <p className="callout" role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>
            관심 공고 목록을 불러오지 못했어요. 담아 둔 공고는 그대로 있어요.{" "}
            <a href="/watchlist" className="link">
              다시 불러오기
            </a>
          </span>
        </p>
      ) : watchlist.length === 0 ? (
        <div className="empty">
          <Bookmark aria-hidden="true" size={28} />
          <p className="empty__title">아직 담아 둔 공고가 없어요</p>
          <p className="empty__text">
            <Link href="/" className="link">
              오늘 공고
            </Link>
            에서 책갈피 버튼을 눌러 담아 보세요.
          </p>
        </div>
      ) : (
        <div className="watched" ref={listRef}>
          {pendingCount > 0 &&
            (loading ? (
              <p className="watched__status" role="status">
                담아 둔 공고 {pendingCount}건을 불러오는 중이에요.
              </p>
            ) : (
              <p className="callout" role="alert">
                <AlertCircle aria-hidden="true" size={16} />
                <span>
                  담아 둔 공고 {pendingCount}건을 불러오지 못했어요.{" "}
                  <button type="button" className="link-btn" onClick={() => setFailedKey(null)}>
                    다시 시도
                  </button>
                </span>
              </p>
            ))}

          {open.length > 0 && (
            <section className="watched__group" aria-labelledby="watched-open">
              <h2 id="watched-open" className={both ? "section__title section__title--first" : "sr-only"}>
                진행 중인 공고 {open.length}건
              </h2>
              <ul className="card-list">
                {open.map((m) => (
                  <li key={m.bid.id}>
                    <BidCard
                      match={m}
                      watched
                      onToggleWatch={unwatch}
                      companyName={profile.companyName}
                      now={now}
                      showOrigin={mode === "demo"}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {changed.length > 0 && (
            <section className="watched__group" aria-labelledby="watched-changed">
              <h2 id="watched-changed" className="section__title section__title--first">
                마감·취소·변경된 공고 {changed.length}건
              </h2>
              <ul className="card-list">
                {changed.map((w) => (
                  <li key={w.id}>
                    <ChangedCard item={w} onUnwatch={unwatch} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/** A watched notice that is no longer open as saved: what happened, and where to go next. */
function ChangedCard({ item, onUnwatch }: { item: WatchedBid & { state: Changed }; onUnwatch: (id: string) => void }) {
  const { id, state, bid, current } = item;
  const { tag, note } = CHANGED[state];
  const headingId = `watched-title-${id}`;
  const title = bid?.title ?? `공고 ${id}`;
  return (
    <article className="bid-card bid-card--no" aria-labelledby={headingId}>
      <div className="bid-card__top">
        <span className={`tag${state === "superseded" ? " tag--accent" : ""}`}>{tag}</span>
        {bid && (
          <>
            <span className="bid-card__spacer" />
            <span className="bid-card__date">{shortDate(bid.closeAt)} 마감</span>
          </>
        )}
      </div>
      <div className="bid-card__body">
        <h3 className="bid-card__title" id={headingId}>
          {bid ? (
            <Link href={`/bids/${encodeURIComponent(id)}`} className="stretched">
              {bid.title}
            </Link>
          ) : (
            title
          )}
        </h3>
        {bid && (
          <p className="bid-card__meta">
            <span>{bid.agency}</span>
            <span aria-hidden="true">·</span>
            <span className="mono bid-card__no">
              {bid.no}-{bid.ord}
            </span>
          </p>
        )}
        <p className="watched__note">{note}</p>
        {state === "superseded" && current && (
          <p>
            <Link href={`/bids/${encodeURIComponent(current.id)}`} className="link watched__link">
              새 차수({current.ord}) 공고 보기 <ArrowRight aria-hidden="true" size={14} />
            </Link>
          </p>
        )}
      </div>
      <button
        type="button"
        className="watch-btn is-on"
        aria-pressed={true}
        aria-label={`관심 공고: ${title}`}
        data-id={id}
        onClick={() => onUnwatch(id)}
      >
        <BookmarkCheck aria-hidden="true" size={18} />
      </button>
    </article>
  );
}
