import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Radar } from "lucide-react";
import type { MatchResult, Verdict } from "../engine/types";
import { DEMO_BIDS, DEMO_PRESPECS } from "../data/demo";
import { dateFromOffset, daysUntil, longToday, shortDate, weekdayName } from "../engine/format";
import { BidCard, PrespecItem } from "../components/BidCard";
import { verdictCounts } from "../components/charts";
import { DemoBadge, SegmentedControl } from "../components/primitives";
import { VERDICT_LABEL } from "../engine/match";

type Filter = "all" | Verdict;
type Sort = "verdict" | "due" | "fit";
type Method = "all" | "negotiation" | "qualification";

const ORDER: Verdict[] = ["go", "check", "no"];

export function Today({
  matches,
  hiddenCount,
  watchlist,
  onToggleWatch,
  companyName,
}: {
  matches: MatchResult[];
  hiddenCount: number;
  watchlist: string[];
  onToggleWatch: (id: string) => void;
  companyName: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("verdict");
  const [method, setMethod] = useState<Method>("all");
  const [showNo, setShowNo] = useState(false);
  const [announce, setAnnounce] = useState("");

  const counts = verdictCounts(matches);
  const newToday = DEMO_BIDS.filter((b) => b.postedOffset === 0).length;
  const goThisWeek = matches.filter((m) => m.verdict === "go" && daysUntil(dateFromOffset(m.bid.closeOffset)) <= 7).length;

  const list = useMemo(() => {
    const byMethod = matches.filter((m) => method === "all" || m.bid.method === method);
    const byVerdict = filter === "all" ? byMethod : byMethod.filter((m) => m.verdict === filter);
    const sorted = [...byVerdict];
    if (sort === "due") sorted.sort((a, b) => a.bid.closeOffset - b.bid.closeOffset);
    if (sort === "fit") sorted.sort((a, b) => b.fit - a.fit);
    return sorted;
  }, [matches, filter, sort, method]);

  // Tell screen-reader users what a filter change did.
  useEffect(() => {
    const t = window.setTimeout(() => setAnnounce(`공고 ${list.length}건 표시`), 300);
    return () => window.clearTimeout(t);
  }, [list.length, filter, method, sort]);

  const grouped = sort === "verdict" && filter === "all";
  const groups = grouped ? ORDER.map((v) => ({ v, items: list.filter((m) => m.verdict === v) })) : [];

  // This week's deadlines for the go/check notices.
  const week = useMemo(() => {
    const days: { date: Date; items: MatchResult[] }[] = [];
    for (let i = 0; i < 5; i++) {
      const d = dateFromOffset(i);
      days.push({
        date: d,
        items: matches.filter((m) => m.verdict !== "no" && dateFromOffset(m.bid.closeOffset).getTime() === d.getTime()),
      });
    }
    return days;
  }, [matches]);

  const activePrespecs = DEMO_PRESPECS.filter((p) => p.expectedNoticeOffset >= 0);

  const renderCard = (m: MatchResult, level: 3 | 4) => (
    <li key={m.bid.id}>
      <BidCard
        match={m}
        watched={watchlist.includes(m.bid.id)}
        onToggleWatch={onToggleWatch}
        companyName={companyName}
        headingLevel={level}
      />
    </li>
  );

  return (
    <div className="today">
      <header className="brief">
        <div className="brief__text">
          <p className="eyebrow">
            {longToday()} 브리핑 <DemoBadge />
          </p>
          <h1 className="brief__title">
            참여가능 공고 <span className="brief__num">{counts.go}</span>건
          </h1>
          <p className="brief__lede">
            진행 중인 SW 공고 {matches.length}건을 {companyName} 프로필과 대조했습니다.
            {goThisWeek > 0 && ` 참여가능 공고 중 ${goThisWeek}건은 7일 안에 마감됩니다.`} 오늘 새로 올라온 공고는 {newToday}건입니다.
          </p>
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
            <h2 id="feed-title" className="section__title">
              공고 피드
            </h2>
            <div className="feed__controls">
              <SegmentedControl<Filter>
                label="판정으로 거르기"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "전체", count: matches.length },
                  { value: "go", label: "참여가능", count: counts.go },
                  { value: "check", label: "확인필요", count: counts.check },
                  { value: "no", label: "참여불가", count: counts.no },
                ]}
              />
              <div className="feed__selects">
                <label className="select">
                  <span className="sr-only">계약방법</span>
                  <select id="filter-method" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
                    <option value="all">모든 계약방법</option>
                    <option value="negotiation">협상에 의한 계약</option>
                    <option value="qualification">적격심사</option>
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
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announce}
            </p>
          </div>

          {list.length === 0 && (
            <div className="empty">
              <p className="empty__title">조건에 맞는 공고가 없어요</p>
              <p className="empty__text">판정이나 계약방법 필터를 바꿔 보세요.</p>
            </div>
          )}

          {grouped ? (
            groups.map(({ v, items }) =>
              items.length === 0 ? null : v === "no" ? (
                <div key={v} className="group group--no">
                  <h3 className="group__toggle-wrap">
                    <button
                      type="button"
                      className="group__toggle"
                      aria-expanded={showNo}
                      aria-controls="group-no-list"
                      onClick={() => setShowNo((s) => !s)}
                    >
                      <span className="group__label">참여불가 {items.length}건</span>
                      <span className="group__hint">참가자격을 충족하지 못한 공고</span>
                      <ChevronDown aria-hidden="true" size={18} className={showNo ? "is-flipped" : undefined} />
                    </button>
                  </h3>
                  <ul id="group-no-list" className="card-list" hidden={!showNo}>
                    {items.map((m) => renderCard(m, 4))}
                  </ul>
                </div>
              ) : (
                <div key={v} className="group">
                  <h3 className={`group__heading group__heading--${v}`}>
                    {VERDICT_LABEL[v]} <span className="num">{items.length}</span>
                  </h3>
                  <ul className="card-list">{items.map((m) => renderCard(m, 4))}</ul>
                </div>
              ),
            )
          ) : (
            <ul className="card-list">{list.map((m) => renderCard(m, 3))}</ul>
          )}
        </section>

        <aside className="rail" aria-label="조기 경보와 일정">
          <section className="rail__block" aria-labelledby="rail-pre">
            <div className="rail__head">
              <h2 id="rail-pre" className="rail__title">
                <Radar aria-hidden="true" size={17} /> 사전규격 조기경보
              </h2>
              <a href="#prespec" className="link">
                전체 보기
              </a>
            </div>
            <p className="rail__lede">본공고 전에 규격이 공개된 사업입니다. 의견 마감 전에 과업 범위를 확인하세요.</p>
            <ul className="rail__list">
              {activePrespecs.slice(0, 3).map((p) => (
                <li key={p.id}>
                  <PrespecItem p={p} compact />
                </li>
              ))}
            </ul>
          </section>

          <section className="rail__block" aria-labelledby="rail-week">
            <h2 id="rail-week" className="rail__title">
              이번 주 마감
            </h2>
            <ol className="week">
              {week.map(({ date, items }) => (
                <li key={date.toISOString()} className={`week__day${items.length ? " has-items" : ""}`}>
                  <span className="week__dow">{weekdayName(date)}</span>
                  <span className="week__date num">{date.getDate()}</span>
                  <span className="week__dots" aria-hidden="true">
                    {items.map((m) => (
                      <i key={m.bid.id} className={`week__dot week__dot--${m.verdict}`} />
                    ))}
                  </span>
                  <span className="sr-only">마감 {items.length}건</span>
                </li>
              ))}
            </ol>
            <ul className="week__list">
              {week
                .flatMap((d) => d.items.map((m) => ({ d: d.date, m })))
                .map(({ d, m }) => (
                  <li key={m.bid.id}>
                    <a href={`#bid-${m.bid.id}`} className="week__item">
                      <span className={`week__dot week__dot--${m.verdict}`} aria-hidden="true" />
                      <span className="week__when num">{shortDate(d)}</span>
                      <span className="week__name">
                        <span className="sr-only">{VERDICT_LABEL[m.verdict]}, </span>
                        {m.bid.title}
                      </span>
                    </a>
                  </li>
                ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
