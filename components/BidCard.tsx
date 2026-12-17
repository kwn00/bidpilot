import Link from "next/link";
import { Bookmark, BookmarkCheck, FilePenLine, FileSearch, Zap } from "lucide-react";
import type { MatchResult } from "@/lib/domain/types";
import { shortDate } from "@/lib/domain/format";
import { titleOnlySw } from "@/lib/domain/sw-basis";
import { DDay, ScoreRing, StatusIcon, VerdictChip } from "./primitives";
import { methodShort, money, needsCheckLabel, requirementsTag } from "./labels";
import { ModeBadge } from "./app-context";

// One notice in a feed. Rendered inside client lists (it takes a handler),
// so it has no "use client" of its own.

export function BidCard({
  match,
  watched,
  onToggleWatch,
  companyName,
  headingLevel = 3,
  now,
  showOrigin = false,
}: {
  match: MatchResult;
  watched: boolean;
  onToggleWatch: (id: string) => void;
  companyName: string;
  headingLevel?: 3 | 4;
  /** The server render's clock (ISO), so D-day and 마감 hydrate without a mismatch. */
  now: string;
  /** Label the card 가상 데이터 / 실데이터, for lists that can hold both (no page-level badge). */
  showOrigin?: boolean;
}) {
  const { bid, verdict, checks, fit, fitReasons, excludedBy } = match;
  const passCount = checks.filter((c) => c.status === "pass").length;
  const issues = checks.filter((c) => c.status !== "pass");
  const isIncumbent = Boolean(companyName) && bid.competition.incumbent?.name === companyName;
  const reqTag = requirementsTag(bid.requirementsStatus);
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
        {reqTag && (
          <span className="tag">
            <FileSearch aria-hidden="true" size={12} /> {reqTag}
          </span>
        )}
        {excludedBy && <span className="tag">제외 키워드로 숨김</span>}
        {titleOnlySw(bid) && (
          <span className="tag" title="발주기관이 SW사업으로 표시하지 않았고, 공고명만 보고 SW 공고로 분류했어요">
            공고명으로만 SW 분류
          </span>
        )}
        {showOrigin && <ModeBadge origin={bid.source} />}
        <span className="bid-card__spacer" />
        <span className="bid-card__due">
          <DDay date={bid.closeAt} now={now} />
          <span className="bid-card__date">{shortDate(bid.closeAt)} 마감</span>
        </span>
      </div>

      <div className="bid-card__body">
        <Heading className="bid-card__title" id={headingId}>
          <Link href={`/bids/${encodeURIComponent(bid.id)}`} className="stretched">
            {bid.title}
          </Link>
        </Heading>
        <p className="bid-card__meta">
          <span>{bid.agency}</span>
          <span aria-hidden="true">·</span>
          <span>{methodShort(bid)}</span>
          <span aria-hidden="true">·</span>
          <span className="num">추정 {money(bid.estPrice)}</span>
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
              <span>{c.status === "fail" ? c.note : needsCheckLabel(c.requirement.title)}</span>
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
        data-id={bid.id}
        onClick={() => onToggleWatch(bid.id)}
      >
        {watched ? <BookmarkCheck aria-hidden="true" size={18} /> : <Bookmark aria-hidden="true" size={18} />}
      </button>
    </article>
  );
}
