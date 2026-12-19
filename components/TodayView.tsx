"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, Info, Radar, Search } from "lucide-react";
import { unpackBids, type PackedBid } from "@/lib/data/wire";
import type { ContractMethod, MatchResult, Prespec, Verdict } from "@/lib/domain/types";
import { VERDICT_LABEL, matchEvery } from "@/lib/domain/match";
import { dayOfMonth, longToday, sameKstDay, shortDate, weekdayName } from "@/lib/domain/format";
import { DEADLINE_BUSINESS_DAYS, closesOn, countPostedSince, deadlineDays, newNoticesSince } from "@/lib/domain/brief";
import { BidCard } from "./BidCard";
import { PrespecItem } from "./PrespecItem";
import { railPrespecs } from "@/lib/domain/prespec";
import { titleOnlySw } from "@/lib/domain/sw-basis";
import { SegmentedControl, useSettled } from "./controls";
import { ModeBadge } from "./app-context";
import { useWorkspace } from "./workspace";
import { verdictCounts } from "./labels";

type Filter = "all" | Verdict;
type Sort = "verdict" | "due" | "fit";
type Method = "all" | ContractMethod;
type GroupKey = Verdict | "flat";

const ORDER: Verdict[] = ["go", "check", "no"];
/** Cards shown per group before "더 보기". */
const PAGE = 30;
/** Deadlines listed under the deadline strip before pointing to the feed. */
const WEEK_LIST_MAX = 8;
/** Dots that fit in one day cell of the deadline strip. */
const WEEK_DOTS_MAX = 3;
/** Pre-specs in the 조기경보 rail. */
const RAIL_PRESPECS = 3;

/** Lower-case and drop spaces, so "정보 시스템" finds "정보시스템". */
const fold = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export function TodayView({
  bids,
  prespecs,
  now,
  truncatedAt,
}: {
  /** The open notices, packed for the trip from the server (lib/data/wire.ts). */
  bids: PackedBid[];
  /** Open pre-specs, soonest 의견 마감 first; the rail picks this company's first. */
  prespecs: Prespec[];
  /** The server's clock (ISO), so the server HTML and hydration agree on D-day and 마감. */
  now: string;
  /** Set when listBids() was cut at this many notices (the ones closing latest were left out). */
  truncatedAt?: number;
}) {
  const { profile, customized, watchlist, toggleWatch } = useWorkspace();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("verdict");
  const [method, setMethod] = useState<Method>("all");
  const [query, setQuery] = useState("");
  const [showNo, setShowNo] = useState(false);
  const [hideTitleOnly, setHideTitleOnly] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const feedTitleRef = useRef<HTMLHeadingElement>(null);

  // `now` comes from the server render, so the server HTML and the first
  // client render agree on which notices are still open and on every verdict
  // (expiry and record-year checks turn at KST midnight).
  const nowMs = Date.parse(now);
  const at = useMemo(() => new Date(nowMs), [nowMs]);
  const all = useMemo(() => unpackBids(bids), [bids]);
  const open = useMemo(() => all.filter((b) => Date.parse(b.closeAt) >= nowMs), [all, nowMs]);
  const every = useMemo(() => matchEvery(open, profile, at), [open, profile, at]);
  const matches = useMemo(() => every.filter((m) => !m.excludedBy), [every]);
  const hiddenCount = every.length - matches.length;
  const counts = verdictCounts(matches);
  // Notices counted as SW only by words in their title (no 정보화사업·SW사업 flag,
  // 업종 1468 or ICT 분류): shown by default, hidden from the feed on request.
  const titleOnlyCount = useMemo(() => matches.filter((m) => titleOnlySw(m.bid)).length, [matches]);
  const feed = useMemo(() => (hideTitleOnly ? matches.filter((m) => !titleOnlySw(m.bid)) : matches), [matches, hideTitleOnly]);
  const feedCounts = verdictCounts(feed);
  // One deadline window for the brief and the rail (lib/domain/brief.ts).
  const days = useMemo(() => deadlineDays(at), [at]);
  const goSoon = matches.filter((m) => m.verdict === "go" && closesOn(m.bid.closeAt, days)).length;
  // New since the last business day began, so a Monday or early-morning brief
  // is not "0 new"; notices hidden by 제외 키워드 are not counted.
  const newCount = useMemo(() => countPostedSince(matches.map((m) => m.bid), newNoticesSince(at)), [matches, at]);
  const methods = useMemo(() => new Set(open.map((b) => b.method)), [open]);
  const watched = useMemo(() => new Set(watchlist), [watchlist]);
  // Open pre-specs by 의견 마감; this company's first, 제외 키워드 left out.
  const rail = useMemo(() => railPrespecs(prespecs, profile, RAIL_PRESPECS), [prespecs, profile]);

  const q = fold(query.trim());
  const list = useMemo(() => {
    const out = feed.filter(
      (m) =>
        (method === "all" || m.bid.method === method) &&
        (filter === "all" || m.verdict === filter) &&
        (!q || fold(`${m.bid.title} ${m.bid.agency} ${m.bid.demandAgency ?? ""} ${m.bid.no}`).includes(q)),
    );
    if (sort === "due") out.sort((a, b) => Date.parse(a.bid.closeAt) - Date.parse(b.bid.closeAt));
    if (sort === "fit") out.sort((a, b) => b.fit - a.fit);
    return out;
  }, [feed, filter, sort, method, q]);

  // Paging restarts whenever the filters change.
  const filterKey = `${filter}|${sort}|${method}|${q}|${hideTitleOnly}`;
  const [paging, setPaging] = useState<{ key: string; limits: Partial<Record<GroupKey, number>> }>({ key: filterKey, limits: {} });
  const limits = paging.key === filterKey ? paging.limits : {};
  const limitOf = (g: GroupKey) => limits[g] ?? PAGE;
  const focusAfterMore = useRef<{ group: GroupKey; index: number } | null>(null);
  const showMore = (g: GroupKey) => {
    const prev = limitOf(g);
    focusAfterMore.current = { group: g, index: prev };
    setPaging({ key: filterKey, limits: { ...limits, [g]: prev + PAGE } });
  };
  // Move focus to the first newly shown card, so keyboard users continue
  // where the list grew instead of at the button that moved down.
  useEffect(() => {
    const f = focusAfterMore.current;
    if (!f) return;
    focusAfterMore.current = null;
    const link = document.querySelector<HTMLElement>(`#feed-list-${f.group} > li:nth-child(${f.index + 1}) .stretched`);
    link?.focus();
  }, [paging]);

  // Tell screen-reader users what a filter or search change did.
  const announce = useSettled(`공고 ${list.length}건 표시`, 400);

  const grouped = sort === "verdict" && filter === "all";
  const groups = grouped ? ORDER.map((v) => ({ v, items: list.filter((m) => m.verdict === v) })) : [];

  // Deadlines of the go/check notices on each day of the window.
  const week = useMemo(() => {
    return days.map((date) => ({
      date,
      items: matches.filter((m) => m.verdict !== "no" && sameKstDay(m.bid.closeAt, date)),
    }));
  }, [matches, days]);
  const weekItems = week.flatMap((d) => d.items.map((m) => ({ d: d.date, m })));

  const showAllByDeadline = () => {
    setFilter("all");
    setMethod("all");
    setQuery("");
    setHideTitleOnly(false);
    setSort("due");
    window.requestAnimationFrame(() => {
      feedTitleRef.current?.scrollIntoView({ block: "start" });
      feedTitleRef.current?.focus({ preventScroll: true });
    });
  };

  const renderList = (g: GroupKey, items: MatchResult[], level: 3 | 4, label: string) => {
    const limit = limitOf(g);
    const rest = items.length - limit;
    return (
      <>
        <ul id={`feed-list-${g}`} className="card-list">
          {items.slice(0, limit).map((m) => (
            <li key={m.bid.id}>
              <BidCard
                match={m}
                watched={watched.has(m.bid.id)}
                onToggleWatch={toggleWatch}
                companyName={profile.companyName}
                headingLevel={level}
                now={now}
              />
            </li>
          ))}
        </ul>
        {rest > 0 && (
          <button type="button" className="btn btn--ghost more-btn" onClick={() => showMore(g)}>
            <span className="sr-only">{label} </span>
            {Math.min(rest, PAGE)}건 더 보기
            <span className="more-btn__count num">남은 {rest}건</span>
          </button>
        )}
      </>
    );
  };

  return (
    <div className="today">
      <header className="brief">
        <div className="brief__text">
          <p className="eyebrow">
            {longToday(at)} 브리핑 <ModeBadge />
          </p>
          <h1 className="brief__title">
            참여가능 공고 <span className="brief__num">{counts.go}</span>건
          </h1>
          <p className="brief__lede">
            진행 중인 SW 공고 {matches.length}건을 {profile.companyName || "우리 회사"} 프로필과 대조했습니다.
            {goSoon > 0 && ` 참여가능 공고 중 ${goSoon}건은 ${DEADLINE_BUSINESS_DAYS}영업일 안에 마감됩니다.`}
            {` 지난 영업일 이후 새로 올라온 공고는 ${newCount}건입니다.`}
          </p>
          {!customized && (
            <p className="brief__demo">
              데모 회사 기준입니다.{" "}
              <Link href="/company" className="link">
                내 회사로 바꾸기
              </Link>
            </p>
          )}
        </div>
        <div className="brief__panel">
          <dl
            className="brief__stats"
            style={{
              gridTemplateColumns: ORDER.map((v) => `minmax(76px, ${Math.max(counts[v], 1)}fr)`).join(" "),
            }}
          >
            {ORDER.map((v) => (
              <div key={v} className={`stat stat--${v}`}>
                <dt>{VERDICT_LABEL[v]}</dt>
                <dd className="num">{counts[v]}</dd>
              </div>
            ))}
          </dl>
          <p className="brief__hidden">
            막대 길이는 건수에 비례합니다.{hiddenCount > 0 && ` 제외 키워드로 숨긴 공고 ${hiddenCount}건은 세지 않았습니다.`}
          </p>
        </div>
      </header>

      <div className="today__grid">
        <section className="feed" aria-labelledby="feed-title">
          <div className="feed__head">
            <h2 id="feed-title" className="section__title" ref={feedTitleRef} tabIndex={-1}>
              공고 피드
            </h2>
            <div className="feed__search">
              <label htmlFor="feed-q" className="sr-only">
                공고명이나 기관으로 찾기
              </label>
              <Search aria-hidden="true" size={17} />
              <input
                ref={searchRef}
                id="feed-q"
                type="search"
                className="input"
                placeholder="공고명이나 기관으로 찾기"
                autoComplete="off"
                enterKeyHint="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="feed__controls">
              <SegmentedControl<Filter>
                label="판정으로 거르기"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "전체", count: feed.length },
                  { value: "go", label: "참여가능", count: feedCounts.go },
                  { value: "check", label: "확인필요", count: feedCounts.check },
                  { value: "no", label: "참여불가", count: feedCounts.no },
                ]}
              />
              <div className="feed__selects">
                <label className="select">
                  <span className="sr-only">계약방법</span>
                  <select id="filter-method" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
                    <option value="all">모든 계약방법</option>
                    <option value="negotiation">협상에 의한 계약</option>
                    <option value="qualification">적격심사</option>
                    {(methods.has("other") || method === "other") && <option value="other">기타 계약방법</option>}
                  </select>
                  <ChevronDown aria-hidden="true" size={16} />
                </label>
                <label className="select">
                  <span className="sr-only">정렬</span>
                  <select id="filter-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                    <option value="verdict">판정순</option>
                    <option value="due">마감 임박순</option>
                    <option value="fit">적합도순</option>
                  </select>
                  <ChevronDown aria-hidden="true" size={16} />
                </label>
              </div>
            </div>
            {(titleOnlyCount > 0 || hideTitleOnly) && (
              <label className="feed__toggle">
                <input type="checkbox" checked={hideTitleOnly} onChange={(e) => setHideTitleOnly(e.target.checked)} />
                <span>
                  공고명으로만 SW로 분류한 공고 숨기기 <span className="num">{titleOnlyCount}건</span>
                </span>
              </label>
            )}
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announce}
            </p>
          </div>

          {truncatedAt !== undefined && (
            <p className="callout" role="note">
              <Info aria-hidden="true" size={16} />
              <span>
                진행 중인 공고가 많아 마감이 가까운 {truncatedAt.toLocaleString("ko-KR")}건만 불러왔어요. 마감이 더 늦은 공고 일부는 이 피드와
                판정 건수에 빠져 있어요.
              </span>
            </p>
          )}

          {list.length === 0 &&
            (matches.length === 0 ? (
              <div className="empty">
                <p className="empty__title">진행 중인 공고가 없어요</p>
                <p className="empty__text">
                  {hiddenCount > 0
                    ? `제외 키워드로 숨긴 공고 ${hiddenCount}건이 있어요. 회사 프로필에서 제외 키워드를 확인해 보세요.`
                    : "새 공고가 수집되면 여기에 표시됩니다."}
                </p>
              </div>
            ) : (
              <div className="empty">
                <p className="empty__title">조건에 맞는 공고가 없어요</p>
                <p className="empty__text">
                  {q ? "검색어를 줄이거나 판정, 계약방법 필터를 바꿔 보세요." : "판정이나 계약방법 필터를 바꿔 보세요."}
                </p>
                {q && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      setQuery("");
                      searchRef.current?.focus();
                    }}
                  >
                    검색어 지우기
                  </button>
                )}
              </div>
            ))}

          {grouped
            ? groups.map(({ v, items }) =>
                items.length === 0 ? null : v === "no" ? (
                  <div key={v} className="group group--no">
                    <h3 className="group__toggle-wrap">
                      <button
                        type="button"
                        className="group__toggle"
                        aria-expanded={showNo}
                        aria-controls="group-no"
                        onClick={() => setShowNo((s) => !s)}
                      >
                        <span className="group__label">참여불가 {items.length}건</span>
                        <span className="group__hint">참가자격을 충족하지 못한 공고</span>
                        <ChevronDown aria-hidden="true" size={18} className={showNo ? "is-flipped" : undefined} />
                      </button>
                    </h3>
                    <div id="group-no" className="group__body" hidden={!showNo}>
                      {renderList(v, items, 4, "참여불가 공고")}
                    </div>
                  </div>
                ) : (
                  <div key={v} className="group">
                    <h3 className={`group__heading group__heading--${v}`}>
                      {VERDICT_LABEL[v]} <span className="num">{items.length}</span>
                    </h3>
                    {renderList(v, items, 4, `${VERDICT_LABEL[v]} 공고`)}
                  </div>
                ),
              )
            : list.length > 0 && <div className="group">{renderList("flat", list, 3, "공고")}</div>}
        </section>

        <aside className="rail" aria-label="조기 경보와 일정">
          <section className="rail__block" aria-labelledby="rail-pre">
            <div className="rail__head">
              <h2 id="rail-pre" className="rail__title">
                <Radar aria-hidden="true" size={17} /> 사전규격 조기경보
              </h2>
              <Link href="/prespecs" className="link">
                전체 보기
              </Link>
            </div>
            <p className="rail__lede">본공고 전에 규격이 공개된 사업입니다. 의견 마감 전에 과업 범위를 확인하세요.</p>
            {rail.length > 0 ? (
              <ul className="rail__list">
                {rail.map(({ p, fit }) => (
                  <li key={p.id}>
                    <PrespecItem p={p} now={now} compact fit={fit} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rail__empty">의견을 받는 사전규격이 지금은 없어요.</p>
            )}
          </section>

          <section className="rail__block" aria-labelledby="rail-week">
            <h2 id="rail-week" className="rail__title">
              {`${DEADLINE_BUSINESS_DAYS}영업일 안 마감`}
            </h2>
            <ol className="week">
              {week.map(({ date, items }) => (
                <li key={date.toISOString()} className={`week__day${items.length ? " has-items" : ""}`}>
                  <span className="week__dow">{weekdayName(date)}</span>
                  <span className="week__date num">{dayOfMonth(date)}</span>
                  <span className="week__dots" aria-hidden="true">
                    {items.slice(0, WEEK_DOTS_MAX).map((m) => (
                      <i key={m.bid.id} className={`week__dot week__dot--${m.verdict}`} />
                    ))}
                    {items.length > WEEK_DOTS_MAX && <span className="week__plus">+</span>}
                  </span>
                  <span className="sr-only">마감 {items.length}건</span>
                </li>
              ))}
            </ol>
            {weekItems.length > 0 ? (
              <ul className="week__list">
                {weekItems.slice(0, WEEK_LIST_MAX).map(({ d, m }) => (
                  <li key={m.bid.id}>
                    <Link href={`/bids/${encodeURIComponent(m.bid.id)}`} className="week__item">
                      <span className={`week__dot week__dot--${m.verdict}`} aria-hidden="true" />
                      <span className="week__when num">{shortDate(d)}</span>
                      <span className="week__name">
                        <span className="sr-only">{VERDICT_LABEL[m.verdict]}, </span>
                        {m.bid.title}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rail__empty">{`${DEADLINE_BUSINESS_DAYS}영업일 안에 마감하는 참여가능·확인필요 공고가 없어요.`}</p>
            )}
            {weekItems.length > WEEK_LIST_MAX && (
              <p className="week__more">
                외 {weekItems.length - WEEK_LIST_MAX}건.{" "}
                <button type="button" className="link-btn" onClick={showAllByDeadline}>
                  피드에서 마감 임박순으로 보기
                </button>
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
