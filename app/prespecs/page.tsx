import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { ModeBadge } from "@/components/app-context";
import { PrespecItem } from "@/components/PrespecItem";

// 사전규격. Nothing here depends on the viewer, so it stays a Server Component.

export const metadata: Metadata = { title: "사전규격" };

export default async function PrespecsPage() {
  const ds = await getDataSource();
  const all = await ds.listPrespecs();
  const nowIso = new Date().toISOString();
  const now = Date.parse(nowIso);
  const byOpinionClose = (a: { opinionCloseAt: string }, b: { opinionCloseAt: string }) =>
    Date.parse(a.opinionCloseAt) - Date.parse(b.opinionCloseAt);
  const waiting = all.filter((p) => p.linkedBidIds.length === 0);
  const active = waiting.filter((p) => Date.parse(p.opinionCloseAt) >= now).sort(byOpinionClose);
  const closed = waiting.filter((p) => Date.parse(p.opinionCloseAt) < now).sort((a, b) => byOpinionClose(b, a));
  const done = all.filter((p) => p.linkedBidIds.length > 0);

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          사전규격 공개 <ModeBadge />
        </p>
        <h1 className="page__title">공고 전에 먼저 보는 사업</h1>
        <p className="page__lede">
          발주기관이 본공고 전에 규격을 공개한 SW 사업입니다. 의견 마감 전에 과업 범위와 자격 조건을 확인하면 제안 준비를 1~2주 앞당길 수 있습니다.
        </p>
      </header>

      <h2 className="section__title section__title--first">의견 접수 중 {active.length}건</h2>
      {active.length > 0 ? (
        <ul className="grid-list">
          {active.map((p) => (
            <li key={p.id}>
              <PrespecItem p={p} now={nowIso} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <p className="empty__title">의견을 받는 사전규격이 없어요</p>
          <p className="empty__text">새 사전규격이 공개되면 여기에 표시됩니다.</p>
        </div>
      )}

      {closed.length > 0 && (
        <>
          <h2 className="section__title section__title--sub">의견 마감, 본공고 대기 {closed.length}건</h2>
          <ul className="grid-list">
            {closed.map((p) => (
              <li key={p.id}>
                <PrespecItem p={p} now={nowIso} />
              </li>
            ))}
          </ul>
        </>
      )}

      {done.length > 0 && (
        <>
          <h2 className="section__title section__title--sub">본공고로 전환된 사전규격</h2>
          <ul className="grid-list">
            {done.map((p) => (
              <li key={p.id}>
                <PrespecItem p={p} now={nowIso} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
