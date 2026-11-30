import { Bookmark, BookmarkCheck, Clock3, FilePenLine, Zap } from "lucide-react";
import type { MatchResult, Prespec } from "../engine/types";
import { dateFromOffset, formatWon, shortDate, daysUntil } from "../engine/format";
import { DDay, ScoreRing, VerdictChip } from "./primitives";
import { METHOD_LABEL } from "./labels";

export function BidCard({
  match,
  watched,
  onToggleWatch,
  companyName,
}: {
  match: MatchResult;
  watched: boolean;
  onToggleWatch: (id: string) => void;
  companyName: string;
}) {
  const { bid, verdict, checks, fit, fitReasons } = match;
  const close = dateFromOffset(bid.closeOffset);
  const fails = checks.filter((c) => c.status === "fail");
  const unknowns = checks.filter((c) => c.status === "unknown");
  const isIncumbent = bid.competition.incumbent?.name === companyName;
  const headingId = `bid-title-${bid.id}`;

  return (
    <article className={`bid-card bid-card--${verdict}`} aria-labelledby={headingId}>
      <div className="bid-card__top">
        <VerdictChip verdict={verdict} size="sm" />
        {bid.urgent && (
          <span className="tag tag--hot">
            <Zap aria-hidden="true" size={12} /> 긴급
          </span>
        )}
        {bid.amended && (
          <span className="tag">
            <FilePenLine aria-hidden="true" size={12} /> 정정
          </span>
        )}
        {isIncumbent && <span className="tag tag--accent">현재 수행 중</span>}
        <span className="bid-card__spacer" />
        <span className="bid-card__due">
          <DDay date={close} />
          <span className="bid-card__date">{shortDate(close)} 마감</span>
        </span>
      </div>

      <div className="bid-card__body">
        <div className="bid-card__main">
          <h3 className="bid-card__title" id={headingId}>
            <a href={`#bid-${bid.id}`} className="stretched">
              {bid.title}
            </a>
          </h3>
          <p className="bid-card__meta">
            <span>{bid.agency}</span>
            <span aria-hidden="true">·</span>
            <span>{METHOD_LABEL[bid.method]}</span>
            <span aria-hidden="true">·</span>
            <span className="num">추정 {formatWon(bid.estPrice)}</span>
          </p>
          <ul className="bid-card__reasons">
            {verdict === "no" &&
              fails.slice(0, 2).map((c) => (
                <li key={c.requirement.id} className="reason reason--fail">
                  {c.requirement.title}: {c.note}
                </li>
              ))}
            {verdict === "check" &&
              unknowns.slice(0, 2).map((c) => (
                <li key={c.requirement.id} className="reason reason--unknown">
                  {c.requirement.title} 확인 필요
                </li>
              ))}
            {verdict !== "no" &&
              checks
                .filter((c) => c.status === "pass")
                .slice(0, verdict === "go" ? 3 : 1)
                .map((c) => (
                  <li key={c.requirement.id} className="reason reason--pass">
                    {c.requirement.title}
                  </li>
                ))}
          </ul>
        </div>
        {verdict !== "no" && (
          <div className="bid-card__score">
            <ScoreRing value={fit} />
            <span className="bid-card__fit">{fitReasons[0] ?? "업무 적합도"}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        className={`watch-btn${watched ? " is-on" : ""}`}
        aria-pressed={watched}
        aria-label={watched ? `${bid.title} 관심 공고에서 빼기` : `${bid.title} 관심 공고에 담기`}
        onClick={() => onToggleWatch(bid.id)}
      >
        {watched ? <BookmarkCheck aria-hidden="true" size={18} /> : <Bookmark aria-hidden="true" size={18} />}
      </button>
    </article>
  );
}

export function PrespecItem({ p, compact }: { p: Prespec; compact?: boolean }) {
  const opinion = dateFromOffset(p.opinionOffset);
  const notice = dateFromOffset(p.expectedNoticeOffset);
  const left = daysUntil(opinion);
  const converted = p.expectedNoticeOffset < 0;
  return (
    <article className={`prespec${compact ? " prespec--compact" : ""}`}>
      <div className="prespec__top">
        {converted ? (
          <span className="tag">본공고 전환</span>
        ) : (
          <span className={`tag ${left <= 2 ? "tag--hot" : "tag--accent"}`}>
            <Clock3 aria-hidden="true" size={12} /> 의견 마감 {left <= 0 ? "오늘" : `D-${left}`}
          </span>
        )}
        <span className="prespec__price num">{formatWon(p.estPrice)}</span>
      </div>
      <h3 className="prespec__title">{p.title}</h3>
      <p className="prespec__meta">
        {p.agency}
        {!converted && <> · 공고 예상 {shortDate(notice)}</>}
      </p>
      {!compact && (
        <>
          <ul className="prespec__list">
            {p.highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
          <p className="prespec__foot">
            <span className="mono">{p.no}</span>
            {p.incumbent && <span>현 수행사 {p.incumbent}</span>}
          </p>
        </>
      )}
    </article>
  );
}
