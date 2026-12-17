import Link from "next/link";
import { ArrowRight, Clock3, FileText } from "lucide-react";
import type { Prespec } from "@/lib/domain/types";
import type { PrespecFit } from "@/lib/domain/prespec";
import { daysUntil, formatWon, shortDate } from "@/lib/domain/format";
import { safeHref } from "./labels";

// A pre-spec (사전규격). No state, so it renders on the server (사전규격 page)
// and inside the client feed rail alike.

/** Why a pre-spec fits the company, as short tags. Empty when nothing matches. */
export function fitTags(fit: PrespecFit | undefined): string[] {
  if (!fit) return [];
  const out: string[] = [];
  if (fit.hits.length > 0) out.push(`관심 키워드 ${fit.hits.slice(0, 3).join(", ")}`);
  if (fit.sameAgency) out.push("수행 이력 있는 기관");
  if (fit.inRange) out.push("희망 금액대");
  return out;
}

/**
 * `now`: the server render's clock (ISO), so the server HTML and hydration agree at the deadline.
 * `fit`: the company match (lib/domain/prespec.ts), shown as tags when given.
 */
export function PrespecItem({ p, now, compact, fit }: { p: Prespec; now: string; compact?: boolean; fit?: PrespecFit }) {
  const tags = fitTags(fit);
  const converted = p.linkedBidIds.length > 0;
  const at = new Date(now);
  const closed = Date.parse(p.opinionCloseAt) < at.getTime();
  const left = daysUntil(p.opinionCloseAt, at);
  const specs = p.specUrls
    .map((s) => ({ name: s.name, href: safeHref(s.url) }))
    .filter((s): s is { name: string; href: string } => s.href !== null);

  return (
    <article className={`prespec${compact ? " prespec--compact" : ""}`}>
      <div className="prespec__top">
        {converted ? (
          <span className="tag">본공고 전환</span>
        ) : closed ? (
          <span className="tag">의견 마감됨</span>
        ) : (
          <span className={`tag ${left <= 2 ? "tag--hot" : "tag--accent"}`}>
            <Clock3 aria-hidden="true" size={12} /> 의견 마감 {left <= 0 ? "오늘" : `D-${left}`}
          </span>
        )}
        {p.estPrice !== null && <span className="prespec__price num">{formatWon(p.estPrice)}</span>}
      </div>
      <h3 className="prespec__title">{p.title}</h3>
      <p className="prespec__meta">
        {p.agency}
        {!converted && p.expectedNoticeAt && <> · 공고 예상 {shortDate(p.expectedNoticeAt)}</>}
      </p>
      {tags.length > 0 && (
        <p className="prespec__fit">
          <span className="sr-only">우리 회사와 맞는 점: </span>
          {tags.map((t) => (
            <span key={t} className="tag tag--fit">
              {t}
            </span>
          ))}
        </p>
      )}
      {!compact && (
        <>
          {p.highlights.length > 0 && (
            <ul className="prespec__list">
              {p.highlights.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          )}
          <p className="prespec__foot">
            <span className="mono">{p.no}</span>
            {p.incumbent && <span>현 수행사 {p.incumbent}</span>}
            {specs.map((s) => (
              <a key={s.href} className="link prespec__link" href={s.href} target="_blank" rel="noopener noreferrer">
                <FileText aria-hidden="true" size={13} /> {s.name || "규격서"}
                <span className="sr-only">(새 창)</span>
              </a>
            ))}
            {converted && (
              <Link className="link prespec__link" href={`/bids/${encodeURIComponent(p.linkedBidIds[0])}`}>
                본공고 보기 <ArrowRight aria-hidden="true" size={13} />
              </Link>
            )}
          </p>
        </>
      )}
    </article>
  );
}
