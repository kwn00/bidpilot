"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import type { Prespec } from "@/lib/domain/types";
import {
  queryPrespecs,
  type AmountBand,
  type PrespecSort,
  type PrespecStage,
} from "@/lib/domain/prespec";
import { formatWon } from "@/lib/domain/format";
import { PrespecItem } from "./PrespecItem";
import { SegmentedControl, useSettled } from "./controls";
import { useWorkspace } from "./workspace";

/** Pre-specs shown before "더 보기". */
const PAGE = 30;

const STAGE_EMPTY: Record<PrespecStage, string> = {
  open: "의견을 받는 사전규격이 없어요",
  waiting: "의견 마감 뒤 본공고를 기다리는 사전규격이 없어요",
  converted: "본공고로 전환된 사전규격이 없어요",
};

/**
 * The 사전규격 list with search, filters and the company match.
 * `now`: the server render's clock (ISO), so the server HTML and hydration agree.
 */
export function PrespecsView({ prespecs, now }: { prespecs: Prespec[]; now: string }) {
  const { profile } = useWorkspace();
  const [stage, setStage] = useState<PrespecStage>("open");
  const [query, setQuery] = useState("");
  const [band, setBand] = useState<AmountBand>("all");
  const [ours, setOurs] = useState<"all" | "ours">("all");
  const [sort, setSort] = useState<PrespecSort>("deadline");
  const searchRef = useRef<HTMLInputElement>(null);

  const at = useMemo(() => new Date(now), [now]);
  const { rows, hidden, counts } = useMemo(
    () => queryPrespecs(prespecs, profile, { stage, q: query, band, oursOnly: ours === "ours", sort }, at),
    [prespecs, profile, stage, query, band, ours, sort, at],
  );

  // Paging restarts whenever the filters change.
  const key = `${stage}|${query.trim()}|${band}|${ours}|${sort}`;
  const [paging, setPaging] = useState({ key, limit: PAGE });
  const limit = paging.key === key ? paging.limit : PAGE;
  const rest = rows.length - limit;
  const focusAt = useRef<number | null>(null);
  const showMore = () => {
    focusAt.current = limit;
    setPaging({ key, limit: limit + PAGE });
  };
  // Keyboard users continue at the first newly shown item, not at the moved button.
  useEffect(() => {
    const i = focusAt.current;
    if (i === null) return;
    focusAt.current = null;
    document.querySelector<HTMLElement>(`#prespec-list > li:nth-child(${i + 1})`)?.focus();
  }, [paging]);

  const announce = useSettled(`사전규격 ${rows.length}건 표시`, 400);
  const filtered = query.trim() !== "" || band !== "all" || ours !== "all";
  const rangeLabel = `${formatWon(profile.amountMin)}~${formatWon(profile.amountMax)}`;

  return (
    <section className="feed" aria-labelledby="prespec-title">
      <div className="feed__head">
        <h2 id="prespec-title" className="sr-only">
          사전규격 목록
        </h2>
        <div className="feed__search">
          <label htmlFor="prespec-q" className="sr-only">
            사업명, 기관, 등록번호로 찾기
          </label>
          <Search aria-hidden="true" size={17} />
          <input
            ref={searchRef}
            id="prespec-q"
            type="search"
            className="input"
            placeholder="사업명, 기관, 등록번호로 찾기"
            autoComplete="off"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="feed__controls">
          <SegmentedControl<PrespecStage>
            label="단계로 거르기"
            value={stage}
            onChange={setStage}
            options={[
              { value: "open", label: "의견 접수 중", count: counts.open },
              { value: "waiting", label: "본공고 대기", count: counts.waiting },
              { value: "converted", label: "본공고 전환", count: counts.converted },
            ]}
          />
          <div className="feed__selects">
            <label className="select">
              <span className="sr-only">우리 회사와 맞는 것</span>
              <select id="prespec-ours" value={ours} onChange={(e) => setOurs(e.target.value as "all" | "ours")}>
                <option value="all">모든 사전규격</option>
                <option value="ours">관심 키워드·수행 기관만</option>
              </select>
              <ChevronDown aria-hidden="true" size={16} />
            </label>
            <label className="select">
              <span className="sr-only">금액</span>
              <select id="prespec-band" value={band} onChange={(e) => setBand(e.target.value as AmountBand)}>
                <option value="all">모든 금액</option>
                <option value="range">희망 금액대 ({rangeLabel})</option>
                <option value="lt1">1억 미만</option>
                <option value="1to5">1억~5억</option>
                <option value="gte5">5억 이상</option>
              </select>
              <ChevronDown aria-hidden="true" size={16} />
            </label>
            <label className="select">
              <span className="sr-only">정렬</span>
              <select id="prespec-sort" value={sort} onChange={(e) => setSort(e.target.value as PrespecSort)}>
                <option value="deadline">{stage === "open" ? "의견 마감 임박순" : "의견 마감 최근순"}</option>
                <option value="fit">우리 회사와 맞는 순</option>
                <option value="price">금액 큰 순</option>
              </select>
              <ChevronDown aria-hidden="true" size={16} />
            </label>
          </div>
        </div>
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {announce}
        </p>
        {hidden > 0 && (
          <p className="brief__hidden">제외 키워드로 숨긴 사전규격 {hidden}건은 목록과 건수에서 뺐어요.</p>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="empty">
          <p className="empty__title">{filtered ? "조건에 맞는 사전규격이 없어요" : STAGE_EMPTY[stage]}</p>
          <p className="empty__text">
            {filtered ? "검색어를 줄이거나 금액, 관심 필터를 바꿔 보세요." : "새 사전규격이 공개되면 여기에 표시됩니다."}
          </p>
          {query.trim() !== "" && (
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
      ) : (
        <>
          <ul id="prespec-list" className="grid-list">
            {rows.slice(0, limit).map(({ p, fit }) => (
              <li key={p.id} tabIndex={-1}>
                <PrespecItem p={p} now={now} fit={fit} />
              </li>
            ))}
          </ul>
          {rest > 0 && (
            <button type="button" className="btn btn--ghost more-btn" onClick={showMore}>
              <span className="sr-only">사전규격 </span>
              {Math.min(rest, PAGE)}건 더 보기
              <span className="more-btn__count num">남은 {rest}건</span>
            </button>
          )}
        </>
      )}
    </section>
  );
}
