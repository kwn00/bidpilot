import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { daysUntil, formatWon, shortDate } from "@/lib/domain/format";

// 사전규격 — minimal version (foundation). The UI agent ports the full view
// from prototype/src/views/Lists.tsx (Prespecs).

export const metadata: Metadata = { title: "사전규격" };

export default async function PrespecsPage() {
  const ds = await getDataSource();
  const all = await ds.listPrespecs();
  const active = all
    .filter((p) => p.linkedBidIds.length === 0)
    .sort((a, b) => Date.parse(a.opinionCloseAt) - Date.parse(b.opinionCloseAt));
  const done = all.filter((p) => p.linkedBidIds.length > 0);

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          사전규격 공개 {ds.mode === "demo" && <span className="demo-badge">가상 데이터</span>}
        </p>
        <h1 className="page__title">공고 전에 먼저 보는 사업</h1>
        <p className="page__lede">
          발주기관이 본공고 전에 규격을 공개한 SW 사업입니다. 의견 마감 전에 과업 범위와 자격 조건을 확인하면 제안 준비를 1~2주 앞당길 수 있습니다.
        </p>
      </header>
      <h2 className="section__title section__title--first">의견 접수 중 {active.length}건</h2>
      <ul className="grid-list">
        {active.map((p) => {
          const left = daysUntil(p.opinionCloseAt);
          return (
            <li key={p.id}>
              <article className="prespec">
                <p className="prespec__top">
                  <span className={`tag ${left <= 2 ? "tag--hot" : "tag--accent"}`}>
                    의견 마감 {left <= 0 ? "오늘" : `D-${left}`}
                  </span>{" "}
                  <span className="prespec__price num">{formatWon(p.estPrice)}</span>
                </p>
                <h3 className="prespec__title">{p.title}</h3>
                <p className="prespec__meta">
                  {p.agency}
                  {p.expectedNoticeAt && <> · 공고 예상 {shortDate(p.expectedNoticeAt)}</>}
                </p>
              </article>
            </li>
          );
        })}
      </ul>
      {done.length > 0 && (
        <>
          <h2 className="section__title section__title--sub">본공고로 전환된 사전규격</h2>
          <ul className="grid-list">
            {done.map((p) => (
              <li key={p.id}>
                <article className="prespec">
                  <p className="prespec__top">
                    <span className="tag">본공고 전환</span>
                  </p>
                  <h3 className="prespec__title">{p.title}</h3>
                  <p className="prespec__meta">{p.agency}</p>
                </article>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
