import Link from "next/link";
import { notFound } from "next/navigation";
import { getDataSource } from "@/lib/data";
import { formatWon, fullDate, fullDateTime } from "@/lib/domain/format";
import { METHOD_LABEL, STATUS_LABEL, VERDICT_LABEL, matchBid } from "@/lib/domain/match";

// 공고 상세 — minimal version (foundation). The UI agent ports the full view
// (stamp, price tools, drafts, 품의서) from prototype/src/views/BidDetail.tsx.

export default async function BidPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ds = await getDataSource();
  const [bid, { profile }] = await Promise.all([ds.getBid(id), ds.getProfile()]);
  if (!bid) notFound();
  const { verdict, checks } = matchBid(bid, profile);

  return (
    <div className="detail">
      <Link href="/" className="back-link">
        오늘 공고로
      </Link>
      <header className="detail__head">
        <p className="detail__chips">
          <span className={`chip chip--${verdict}`}>{VERDICT_LABEL[verdict]}</span>{" "}
          <span className="tag">{METHOD_LABEL[bid.method]}</span> <span className="tag">{bid.workType}</span>{" "}
          {bid.source === "demo" && <span className="demo-badge">가상 데이터</span>}
        </p>
        <h1 className="detail__title">{bid.title}</h1>
        <p className="detail__sub">
          {bid.agency} · <span className="mono">{`${bid.no}-${bid.ord}`}</span>
        </p>
        {bid.summary && <p className="detail__summary">{bid.summary}</p>}
      </header>

      <dl className="kv">
        <div>
          <dt>추정가격</dt>
          <dd className="num">{formatWon(bid.estPrice)}</dd>
        </div>
        <div>
          <dt>입찰 마감</dt>
          <dd className="num">{fullDateTime(bid.closeAt)}</dd>
        </div>
        <div>
          <dt>개찰</dt>
          <dd className="num">{fullDate(bid.openAt)}</dd>
        </div>
      </dl>

      <section className="section" aria-labelledby="checks-title">
        <h2 id="checks-title" className="section__title">
          판정 근거
        </h2>
        <ol className="checks">
          {checks.map((c) => (
            <li key={c.requirement.id} className={`check check--${c.status}`}>
              <div className="check__body">
                <p className="check__title">
                  {c.requirement.title}{" "}
                  <span className={`check__status check__status--${c.status}`}>{STATUS_LABEL[c.status]}</span>
                </p>
                <p className="check__note">{c.note}</p>
                <blockquote className="check__quote">
                  <p>{c.requirement.source.quote}</p>
                  <footer>
                    <span className={`src src--${c.requirement.source.kind}`}>
                      {c.requirement.source.kind === "api" ? "공고 데이터" : "첨부 문서"}
                    </span>{" "}
                    {c.requirement.source.label}
                  </footer>
                </blockquote>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {bid.noticeUrl && (
        <p>
          <a className="link" href={bid.noticeUrl} target="_blank" rel="noopener noreferrer">
            나라장터에서 공고 원문 열기<span className="sr-only">(새 창)</span>
          </a>
        </p>
      )}
    </div>
  );
}
