import { useState } from "react";
import { ArrowLeft, Bookmark, BookmarkCheck, ExternalLink, FilePenLine, FileSignature, Quote, Zap } from "lucide-react";
import type { MatchResult, Profile } from "../engine/types";
import { STATUS_LABEL } from "../engine/match";
import { dateFromOffset, daysUntil, formatWon, fullDate, mean, shortDate } from "../engine/format";
import { DEMO_PRESPECS } from "../data/demo";
import { METHOD_LABEL } from "../components/labels";
import { DDay, DemoBadge, Section, StatusIcon, VerdictChip, VerdictStamp } from "../components/primitives";
import { BiddersBars, TechScoreChart } from "../components/charts";
import { NegotiationSimulator, QualificationCalculator } from "../components/PriceTools";
import { DraftPanel } from "../components/DraftPanel";
import { ApprovalMemo } from "../components/ApprovalMemo";

export function BidDetail({
  match,
  profile,
  watched,
  onToggleWatch,
  notify,
}: {
  match: MatchResult;
  profile: Profile;
  watched: boolean;
  onToggleWatch: (id: string) => void;
  notify: (msg: string) => void;
}) {
  const { bid, verdict, checks } = match;
  const [memoOpen, setMemoOpen] = useState(false);
  const close = dateFromOffset(bid.closeOffset);
  const inc = bid.competition.incumbent;
  const isIncumbent = inc?.name === profile.companyName;
  const prespec = bid.prespecId ? DEMO_PRESPECS.find((p) => p.id === bid.prespecId) : undefined;
  const avgBidders = mean(bid.competition.pastBidders);
  const counts = {
    pass: checks.filter((c) => c.status === "pass").length,
    unknown: checks.filter((c) => c.status === "unknown").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };

  const timeline = [
    { label: "공고 게시", date: dateFromOffset(bid.postedOffset) },
    ...(bid.amended ? [{ label: "정정공고", date: dateFromOffset(bid.amended.offset), note: bid.amended.reason }] : []),
    ...(bid.questionOffset !== undefined ? [{ label: "질의 마감", date: dateFromOffset(bid.questionOffset) }] : []),
    { label: bid.method === "negotiation" ? "제안서·입찰 마감" : "입찰 마감", date: close },
    { label: "개찰", date: dateFromOffset(bid.openOffset) },
    ...(bid.method === "negotiation" ? [{ label: "제안서 평가·협상", date: dateFromOffset(bid.openOffset + 3), note: "예상" }] : []),
  ];

  return (
    <div className="detail">
      <a href="#today" className="back-link">
        <ArrowLeft aria-hidden="true" size={16} /> 오늘 공고로
      </a>

      <header className="detail__head">
        <div className="detail__chips">
          <VerdictChip verdict={verdict} />
          <span className="tag">{METHOD_LABEL[bid.method]}</span>
          <span className="tag">{bid.workType}</span>
          {bid.urgent && (
            <span className="tag tag--hot">
              <Zap aria-hidden="true" size={12} /> 긴급공고
            </span>
          )}
          {bid.amended && (
            <span className="tag">
              <FilePenLine aria-hidden="true" size={12} /> 정정 {Number(bid.ord)}차
            </span>
          )}
          <DemoBadge />
        </div>
        <h1 className="detail__title">{bid.title}</h1>
        <p className="detail__sub">
          <span>{bid.agency}</span>
          <span aria-hidden="true">·</span>
          <span className="mono">
            {bid.no}-{bid.ord}
          </span>
        </p>
        <p className="detail__summary">{bid.summary}</p>
        <VerdictStamp verdict={verdict} />
      </header>

      <div className="detail__grid">
        <section className="summary-card" aria-label="요약과 작업">
            <dl className="kv">
              <div>
                <dt>추정가격</dt>
                <dd className="num">{formatWon(bid.estPrice)}</dd>
              </div>
              {bid.basePrice && (
                <div>
                  <dt>기초금액</dt>
                  <dd className="num">{formatWon(bid.basePrice)}</dd>
                </div>
              )}
              <div>
                <dt>입찰 마감</dt>
                <dd className="num">
                  {fullDate(close)} <DDay date={close} />
                </dd>
              </div>
              <div>
                <dt>지역</dt>
                <dd>
                  {(() => {
                    const r = bid.requirements.find((q) => q.rule.type === "region");
                    return r && r.rule.type === "region" ? (r.rule.allowed === "nationwide" ? "전국" : r.rule.allowed.join(", ")) : "-";
                  })()}
                </dd>
              </div>
            </dl>
            <div className="summary-card__actions">
              <button type="button" className="btn btn--accent" onClick={() => setMemoOpen(true)}>
                <FileSignature aria-hidden="true" size={17} /> 참여 품의서 만들기
              </button>
              <button type="button" className="btn btn--ghost" aria-pressed={watched} onClick={() => onToggleWatch(bid.id)}>
                {watched ? <BookmarkCheck aria-hidden="true" size={17} /> : <Bookmark aria-hidden="true" size={17} />}
                관심 공고
              </button>
              <a className="btn btn--ghost" href="https://www.g2b.go.kr" target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden="true" size={16} /> 나라장터 열기<span className="sr-only">(새 창)</span>
              </a>
            </div>
            <p className="summary-card__fine">가상 공고라 나라장터에는 원문이 없습니다. 실데이터 연결 후에는 공고 원문으로 바로 이동합니다.</p>
          </section>
        <div className="detail__main">
          <Section
            title="판정 근거"
            eyebrow={`${checks.length}개 항목 · 충족 ${counts.pass} · 확인필요 ${counts.unknown} · 미충족 ${counts.fail}`}
          >
            <ol className="checks">
              {checks.map((c) => (
                <li key={c.requirement.id} className={`check check--${c.status}`}>
                  <StatusIcon status={c.status} decorative />
                  <div className="check__body">
                    <p className="check__title">
                      {c.requirement.title}
                      <span className={`check__status check__status--${c.status}`}>{STATUS_LABEL[c.status]}</span>
                    </p>
                    <p className="check__note">{c.note}</p>
                    <blockquote className="check__quote">
                      <Quote aria-hidden="true" size={14} />
                      <p>{c.requirement.source.quote}</p>
                      <footer>
                        <span className={`src src--${c.requirement.source.kind}`}>
                          {c.requirement.source.kind === "api" ? "공고 데이터" : "첨부 문서"}
                        </span>
                        {c.requirement.source.label}
                      </footer>
                    </blockquote>
                  </div>
                </li>
              ))}
            </ol>
          </Section>

          <Section title="경쟁 환경" eyebrow="같은 기관의 유사 공고 기준">
            <div className="compete">
              <div className={`incumbent${isIncumbent ? " is-us" : ""}`}>
                <p className="incumbent__label">현 수행사</p>
                {inc ? (
                  <>
                    <p className="incumbent__name">
                      {inc.name}
                      {isIncumbent && <span className="tag tag--accent">우리 회사</span>}
                    </p>
                    <p className="incumbent__meta num">
                      {inc.period} · {formatWon(inc.amount)} · {inc.years}년 연속
                    </p>
                  </>
                ) : (
                  <p className="incumbent__name incumbent__name--muted">신규 사업 또는 정보 없음</p>
                )}
              </div>
              <div className="compete__bidders">
                <p className="incumbent__label">참가업체 수(최근 {bid.competition.pastBidders.length}건)</p>
                <BiddersBars counts={bid.competition.pastBidders} />
                <p className="compete__avg num">평균 {avgBidders.toFixed(1)}개사</p>
              </div>
            </div>
            {bid.method === "negotiation" && bid.competition.techScores && bid.competition.techScores.length > 0 && (
              <TechScoreChart
                scores={bid.competition.techScores}
                maxTech={bid.ratio?.tech ?? 90}
                pricePoints={bid.ratio?.price ?? 10}
              />
            )}
          </Section>

          <Section
            title={bid.method === "negotiation" ? "가격점수 시뮬레이터" : "투찰 구간 계산기"}
            eyebrow={bid.method === "negotiation" ? `기술 ${bid.ratio?.tech} : 가격 ${bid.ratio?.price}` : "적격심사 · 낙찰하한가 기준"}
          >
            {bid.method === "negotiation" ? <NegotiationSimulator bid={bid} /> : <QualificationCalculator bid={bid} />}
          </Section>

          <Section title={bid.method === "negotiation" ? "제안서 초안" : "준비 목록"} eyebrow="초안은 시작점입니다">
            <DraftPanel match={match} profile={profile} notify={notify} />
          </Section>
        </div>

        <aside className="detail__side" aria-label="일정과 과업 범위">
          <div className="timeline-card">
            <h2 className="rail__title">일정</h2>
            <ol className="timeline">
              {timeline.map((t) => {
                const past = daysUntil(t.date) < 0;
                const today = daysUntil(t.date) === 0;
                return (
                  <li key={t.label} className={`timeline__item${past ? " is-past" : ""}${today ? " is-today" : ""}`}>
                    <span className="timeline__dot" aria-hidden="true" />
                    <span className="timeline__label">{t.label}</span>
                    <span className="timeline__date num">
                      {shortDate(t.date)}
                      {"note" in t && t.note ? ` · ${t.note}` : ""}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="scope-card">
            <h2 className="rail__title">과업 범위</h2>
            <ul className="scope">
              {bid.scope.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            {prespec && (
              <p className="scope__note">
                사전규격 <span className="mono">{prespec.no}</span>에서 전환된 공고입니다.
              </p>
            )}
          </div>
        </aside>
      </div>

      <ApprovalMemo open={memoOpen} onClose={() => setMemoOpen(false)} match={match} profile={profile} notify={notify} />
    </div>
  );
}
