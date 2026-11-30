import { Bookmark, BookmarkCheck, Clock3, FilePenLine, Zap } from "lucide-react";
import type { MatchResult, Prespec } from "../engine/types";
import { dateFromOffset, formatWon, shortDate, daysUntil } from "../engine/format";
import { DDay, ScoreRing, StatusIcon, VerdictChip } from "./primitives";
import { METHOD_SHORT } from "./labels";

export function BidCard({
  match,
  watched,
  onToggleWatch,
  companyName,
  headingLevel = 3,
}: {
  match: MatchResult;
  watched: boolean;
  onToggleWatch: (id: string) => void;
  companyName: string;
  headingLevel?: 3 | 4;
}) {
  const { bid, verdict, checks, fit, fitReasons, excludedBy } = match;
  const close = dateFromOffset(bid.closeOffset);
  const passCount = checks.filter((c) => c.status === "pass").length;
  const issues = checks.filter((c) => c.status !== "pass");
  const isIncumbent = bid.competition.incumbent?.name === companyName;
  const headingId = `bid-title-${bid.id}`;
  const Heading = headingLevel === 4 ? "h4" : "h3";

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
        {excludedBy && <span className="tag">제외 키워드로 숨김</span>}
        <span className="bid-card__spacer" />
        <span className="bid-card__due">
          <DDay date={close} />
          <span className="bid-card__date">{shortDate(close)} 마감</span>
        </span>
      </div>

      <div className="bid-card__body">
        <Heading className="bid-card__title" id={headingId}>
          <a href={`#bid-${bid.id}`} className="stretched">
            {bid.title}
          </a>
        </Heading>
        <p className="bid-card__meta">
          <span>{bid.agency}</span>
          <span aria-hidden="true">·</span>
          <span>{METHOD_SHORT[bid.method]}</span>
          <span aria-hidden="true">·</span>
          <span className="num">추정 {formatWon(bid.estPrice)}</span>
          <span aria-hidden="true">·</span>
          <span className="mono bid-card__no">{bid.no}</span>
        </p>
        <ul className="bid-card__reasons">
          <li className="reason reason--tally">
            <span className="reason__mark">
              {passCount}/{checks.length}
            </span>
            참가자격 충족
          </li>
          {issues.slice(0, 2).map((c) => (
            <li key={c.requirement.id} className={`reason reason--${c.status}`}>
              <StatusIcon status={c.status} />
              <span>
                {c.status === "fail" ? c.note : `${c.requirement.title} 확인 필요`}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {verdict !== "no" && (
        <div className="bid-card__fit">
          <ScoreRing value={fit} />
          <span>
            적합도
            <span className="bid-card__fit-why">{fitReasons[0] ?? "업무 분야"}</span>
          </span>
        </div>
      )}

      <button
        type="button"
        className={`watch-btn${watched ? " is-on" : ""}`}
        aria-pressed={watched}
        aria-label={`관심 공고: ${bid.title}`}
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
