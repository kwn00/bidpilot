"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ExternalLink,
  FilePenLine,
  FileSearch,
  FileSignature,
  FileText,
  FileWarning,
  Quote,
  Zap,
} from "lucide-react";
import type { AttachmentRead, Bid, CheckResult, Requirement } from "@/lib/domain/types";
import { STATUS_LABEL, matchBid } from "@/lib/domain/match";
import { businessDayNumber, daysUntil, formatWon, fullDateTime, kstDayStart, mean, shortDate, timeOfDay } from "@/lib/domain/format";
import { DEFAULT_LOWER_RATE, assumedBasePrice } from "@/lib/domain/pricing";
import { attachmentsWithReads } from "@/lib/domain/attachments";
import { swBasisLabels, titleOnlySw } from "@/lib/domain/sw-basis";
import { DDay, Section, StatusIcon, VerdictChip, VerdictStamp } from "./primitives";
import { BiddersBars, TechScoreChart } from "./charts";
import { DEFAULT_RATIO, NegotiationSimulator, QualificationCalculator } from "./PriceTools";
import { DraftPanel } from "./DraftPanel";
import { ApprovalMemo } from "./ApprovalMemo";
import type { BidPlan } from "./drafts";
import { ModeBadge } from "./app-context";
import { useWorkspace } from "./workspace";
import { G2B_HOME, methodLabel, money, requirementsNote, safeHref } from "./labels";

interface TimelineItem {
  label: string;
  date: string;
  /** Show the KST time next to the date. */
  withTime?: boolean;
  note?: string;
}

/** `now`: the server render's clock (ISO), so D-day and the timeline hydrate without a mismatch. */
export function BidDetail({ bid, prespecNo, now }: { bid: Bid; prespecNo?: string; now: string }) {
  const { profile, isWatched, toggleWatch } = useWorkspace();
  const [memoOpen, setMemoOpen] = useState(false);
  // What the price tool is set to, for the 품의서's 투찰 기준(안).
  const [plan, setPlan] = useState<BidPlan>({});
  const at = useMemo(() => new Date(now), [now]);
  const match = useMemo(() => matchBid(bid, profile, at), [bid, profile, at]);
  const { verdict, checks, paperwork, asides } = match;
  const eligibility = checks.filter((x) => !x.document);
  const documents = checks.filter((x) => x.document);
  const watched = isWatched(bid.id);
  // The notice's own origin decides: while live notices are unavailable the
  // pages show demo notices, but a saved live notice can still be opened.
  const live = bid.source === "live";

  const c = bid.competition;
  const inc = c.incumbent;
  const isIncumbent = Boolean(inc && profile.companyName && inc.name === profile.companyName);
  const bidders = c.pastBidders ?? [];
  const hasCompetition = Boolean(inc || bidders.length || c.techScores?.length || c.assessRates?.length);
  const counts = {
    pass: checks.filter((x) => x.status === "pass").length,
    unknown: checks.filter((x) => x.status === "unknown").length,
    fail: checks.filter((x) => x.status === "fail").length,
  };
  const reqNote = requirementsNote(bid.requirementsStatus, bid.attachments.length);
  const regionReq = bid.requirements.find((q) => q.rule.type === "region");
  const regionText =
    regionReq && regionReq.rule.type === "region"
      ? regionReq.rule.allowed === "nationwide"
        ? "전국"
        : regionReq.rule.allowed.join(", ")
      : "공고에서 확인";

  const base = bid.method === "qualification" ? assumedBasePrice(bid) : null;
  const priceTool =
    bid.method === "negotiation" ? "negotiation" : bid.method === "qualification" && base ? "qualification" : null;
  const ratio = bid.ratio ?? DEFAULT_RATIO;

  const noticeHref = (live && safeHref(bid.noticeUrl)) || G2B_HOME;
  const reads = live ? (bid.attachmentReads ?? []) : [];
  // A file with no safe link is listed only when the job recorded something about it.
  const attachments = attachmentsWithReads(bid.attachments, reads)
    .map((a, i) => ({ key: a.url ?? `${a.name}-${i}`, name: a.name, href: safeHref(a.url), read: a.read }))
    .filter((a) => a.href !== null || a.read !== undefined);
  const unreadFiles = attachments.filter((a) => a.read?.state === "unread");
  const unreadCount = unreadFiles.length;

  const timeline: TimelineItem[] = [
    { label: "공고 게시", date: bid.postedAt },
    ...(bid.amended ? [{ label: "정정공고", date: bid.amended.at, note: bid.amended.reason }] : []),
    ...(bid.questionAt ? [{ label: "질의 마감", date: bid.questionAt, withTime: true }] : []),
    { label: bid.method === "negotiation" ? "제안서·입찰 마감" : "입찰 마감", date: bid.closeAt, withTime: true },
    { label: "개찰", date: bid.openAt, withTime: true },
    ...(bid.method === "negotiation"
      ? [{ label: "제안서 평가·협상", date: kstDayStart(businessDayNumber(3, new Date(bid.openAt))).toISOString(), note: "예상" }]
      : []),
  ];

  return (
    <div className="detail">
      <Link href="/" className="back-link">
        <ArrowLeft aria-hidden="true" size={16} /> 오늘 공고로
      </Link>

      <header className="detail__head">
        <div className="detail__chips">
          <VerdictChip verdict={verdict} />
          <span className="tag">{methodLabel(bid)}</span>
          {bid.workType && <span className="tag">{bid.workType}</span>}
          {bid.urgent && (
            <span className="tag tag--hot">
              <Zap aria-hidden="true" size={12} /> 긴급공고
            </span>
          )}
          {bid.amended && (
            <span className="tag">
              <FilePenLine aria-hidden="true" size={12} /> {Number(bid.ord) > 0 ? `정정 ${Number(bid.ord)}차` : "정정"}
            </span>
          )}
          <ModeBadge origin={bid.source} />
        </div>
        <h1 className="detail__title">{bid.title}</h1>
        <p className="detail__sub">
          <span>{bid.agency}</span>
          {bid.demandAgency && bid.demandAgency !== bid.agency && (
            <>
              <span aria-hidden="true">·</span>
              <span>수요기관 {bid.demandAgency}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="mono">
            {bid.no}-{bid.ord}
          </span>
        </p>
        {bid.summary && <p className="detail__summary">{bid.summary}</p>}
        <VerdictStamp verdict={verdict} />
      </header>

      <div className="detail__grid">
        <section className="summary-card" aria-label="요약과 작업">
          <dl className="kv">
            <div>
              <dt>추정가격</dt>
              <dd className="num">{money(bid.estPrice)}</dd>
            </div>
            {bid.basePrice !== undefined && (
              <div>
                <dt>기초금액</dt>
                <dd className="num">{formatWon(bid.basePrice)}</dd>
              </div>
            )}
            <div>
              <dt>입찰 마감</dt>
              <dd className="num">
                {fullDateTime(bid.closeAt)} <DDay date={bid.closeAt} now={now} />
              </dd>
            </div>
            <div>
              <dt>지역</dt>
              <dd>{regionText}</dd>
            </div>
            {bid.swReasons && (
              <div>
                <dt>SW 분류 근거</dt>
                <dd>
                  {swBasisLabels(bid.swReasons).join(", ")}
                  {titleOnlySw(bid) && <span className="tag">공고명으로만 분류</span>}
                </dd>
              </div>
            )}
          </dl>
          <div className="summary-card__actions">
            <button type="button" className="btn btn--accent" onClick={() => setMemoOpen(true)}>
              <FileSignature aria-hidden="true" size={17} /> 참여 품의서 만들기
            </button>
            <button type="button" className="btn btn--ghost" aria-pressed={watched} onClick={() => toggleWatch(bid.id)}>
              {watched ? <BookmarkCheck aria-hidden="true" size={17} /> : <Bookmark aria-hidden="true" size={17} />}
              관심 공고
            </button>
            <a className="btn btn--ghost" href={noticeHref} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" size={16} /> {live && bid.noticeUrl ? "공고 원문 열기" : "나라장터 열기"}
              <span className="sr-only">(새 창)</span>
            </a>
          </div>
          <p className="summary-card__fine">
            {live
              ? "판정은 수집한 공고 데이터와 첨부 문서 분석 결과로 계산했습니다. 원문과 다를 수 있으니 투찰 전에 확인하세요."
              : "가상 공고라 나라장터에는 원문이 없습니다. 실데이터 연결 후에는 공고 원문으로 바로 이동합니다."}
          </p>
        </section>

        <div className="detail__main">
          <Section
            title="판정 근거"
            eyebrow={`${checks.length}개 항목 · 충족 ${counts.pass} · 확인필요 ${counts.unknown} · 미충족 ${counts.fail}`}
          >
            {reqNote && (
              <p className="callout">
                <FileSearch aria-hidden="true" size={16} />
                <span>{reqNote}</span>
              </p>
            )}
            <ol className="checks">
              {eligibility.map((x) => (
                <CheckItem key={x.requirement.id} check={x} unreadFiles={unreadFiles} />
              ))}
            </ol>
            {(documents.length > 0 || paperwork.length > 0) && (
              <div className="checks-group">
                <h3 className="checks-group__title">준비할 서류</h3>
                <p className="checks-group__lede">
                  {documents.length > 0
                    ? "제조사·공급사에서 받아야 하는 서류는 확보할 수 있는지 확인이 필요합니다. 서약서는 제출만 하면 됩니다."
                    : "모든 업체가 내는 서약·확약서라 판정에는 넣지 않았습니다. 제출만 챙기세요."}
                </p>
                <ol className="checks">
                  {documents.map((x) => (
                    <CheckItem key={x.requirement.id} check={x} unreadFiles={unreadFiles} />
                  ))}
                  {paperwork.map((r) => (
                    <PaperItem key={r.id} req={r} tag="제출" />
                  ))}
                </ol>
              </div>
            )}
            {asides.length > 0 && (
              <details className="checks-group checks-group--aside">
                <summary className="checks-group__title">참가자격이 아닌 항목 {asides.length}개</summary>
                <p className="checks-group__lede">문서 분석에서 평가·배점 항목으로 본 내용이라 판정에는 넣지 않았습니다.</p>
                <ol className="checks">
                  {asides.map((r) => (
                    <PaperItem key={r.id} req={r} tag="평가 항목" />
                  ))}
                </ol>
              </details>
            )}
          </Section>

          <Section title="경쟁 환경" eyebrow="같은 기관의 유사 공고 기준">
            {hasCompetition ? (
              <>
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
                    {bidders.length > 0 ? (
                      <>
                        <p className="incumbent__label">참가업체 수(최근 {bidders.length}건)</p>
                        <BiddersBars counts={bidders} />
                        <p className="compete__avg num">평균 {mean(bidders).toFixed(1)}개사</p>
                      </>
                    ) : (
                      <>
                        <p className="incumbent__label">참가업체 수</p>
                        <p className="incumbent__name incumbent__name--muted">정보 없음</p>
                      </>
                    )}
                  </div>
                </div>
                {bid.method === "negotiation" && c.techScores && c.techScores.length > 0 && (
                  <TechScoreChart scores={c.techScores} maxTech={ratio.tech} pricePoints={ratio.price} />
                )}
              </>
            ) : (
              <div className="empty empty--inline">
                <p className="empty__title">경쟁 데이터 없음</p>
                <p className="empty__text">개찰 결과는 아직 수집하지 않아 현 수행사, 참가업체 수, 과거 기술점수 분포를 보여 드리지 못해요.</p>
              </div>
            )}
          </Section>

          {priceTool === "negotiation" && (
            <Section
              title="가격점수 시뮬레이터"
              eyebrow={
                bid.ratio
                  ? `공고 배점 · 기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price}`
                  : `배점 정보 없음 · 기술 ${DEFAULT_RATIO.tech} : 가격 ${DEFAULT_RATIO.price} 가정`
              }
            >
              <NegotiationSimulator bid={bid} onRate={(rate) => setPlan({ rate })} />
            </Section>
          )}
          {priceTool === "qualification" && base && (
            <Section title="투찰 구간 계산기" eyebrow="적격심사 · 낙찰하한가 기준">
              <QualificationCalculator bid={bid} base={base} rate={bid.lowerRate ?? DEFAULT_LOWER_RATE} onAmount={(amount) => setPlan({ amount })} />
            </Section>
          )}

          <Section title={bid.method === "negotiation" ? "제안서 초안" : "준비 목록"} eyebrow="초안은 시작점입니다">
            <DraftPanel match={match} profile={profile} />
          </Section>
        </div>

        <aside className="detail__side" aria-label="일정과 과업 범위">
          <div className="timeline-card">
            <h2 className="rail__title">일정</h2>
            <ol className="timeline">
              {timeline.map((t) => {
                const d = daysUntil(t.date, at);
                return (
                  <li key={t.label} className={`timeline__item${d < 0 ? " is-past" : ""}${d === 0 ? " is-today" : ""}`}>
                    <span className="timeline__dot" aria-hidden="true" />
                    <span className="timeline__label">{t.label}</span>
                    <span className="timeline__date num">
                      {shortDate(t.date)}
                      {t.withTime && ` ${timeOfDay(t.date)}`}
                      {t.note ? ` · ${t.note}` : ""}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="scope-card">
            <h2 className="rail__title">과업 범위</h2>
            {bid.scope.length > 0 ? (
              <ul className="scope">
                {bid.scope.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            ) : (
              <p className="scope__note">
                {bid.requirementsStatus === "extracted"
                  ? "공고에 과업 범위가 따로 정리되어 있지 않아요. 제안요청서를 확인하세요."
                  : "첨부 문서를 분석하면 과업 범위를 정리해 보여 드려요."}
              </p>
            )}
            {prespecNo && (
              <p className="scope__note">
                사전규격 <span className="mono">{prespecNo}</span>에서 전환된 공고입니다.
              </p>
            )}
          </div>

          {attachments.length > 0 && (
            <div className="scope-card">
              <h2 className="rail__title">첨부 문서</h2>
              {unreadCount > 0 && (
                <p className="scope__note">
                  {attachments.length}개 중 {unreadCount}개는 자동으로 읽지 못했어요. 이 파일의 참가자격은 직접 열어 확인하세요.
                </p>
              )}
              <ul className="attach-list">
                {attachments.map((a) => (
                  <li key={a.key}>
                    {a.href ? (
                      <a className="attach-list__link" href={a.href} target="_blank" rel="noopener noreferrer">
                        {a.read && a.read.state !== "read" ? <FileWarning aria-hidden="true" size={15} /> : <FileText aria-hidden="true" size={15} />}
                        <AttachmentLabel name={a.name} read={a.read} />
                        <span className="sr-only">(새 창)</span>
                      </a>
                    ) : (
                      <span className="attach-list__link attach-list__link--plain">
                        <FileWarning aria-hidden="true" size={15} />
                        <AttachmentLabel name={a.name} read={a.read} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      <ApprovalMemo open={memoOpen} onClose={() => setMemoOpen(false)} match={match} profile={profile} plan={plan} />
    </div>
  );
}

type FileRow = { key: string; name: string; href: string | null; read?: AttachmentRead };

/** File name, and under it what the extraction job made of it (when it ran). */
function AttachmentLabel({ name, read }: { name: string; read?: AttachmentRead }) {
  return (
    <span className="attach-list__text">
      <span>{name || "첨부 문서"}</span>
      {read && (
        <span className={`attach-list__state attach-list__state--${read.state}`}>
          {read.state === "read" ? "자동 분석함" : read.state === "partial" ? `일부만 분석 · ${read.reason}` : `읽지 못함 · ${read.reason}`}
        </span>
      )}
    </span>
  );
}

function SourceQuote({ req }: { req: Requirement }) {
  return (
    <blockquote className="check__quote">
      <Quote aria-hidden="true" size={14} />
      <p>{req.source.quote}</p>
      <footer>
        <span className={`src src--${req.source.kind}`}>{req.source.kind === "api" ? "공고 데이터" : "첨부 문서"}</span>
        {req.source.label}
      </footer>
    </blockquote>
  );
}

/** One checked requirement: status, why, and the quote it was read from. */
function CheckItem({ check: x, unreadFiles }: { check: CheckResult; unreadFiles: readonly FileRow[] }) {
  return (
    <li className={`check check--${x.status}`}>
      <StatusIcon status={x.status} decorative />
      <div className="check__body">
        <p className="check__title">
          {x.requirement.title}
          <span className={`check__status check__status--${x.status}`}>{STATUS_LABEL[x.status]}</span>
        </p>
        <p className="check__note">{x.note}</p>
        {x.requirement.id.startsWith("x-unread") && unreadFiles.length > 0 ? (
          <UnreadFileList files={unreadFiles} />
        ) : (
          <SourceQuote req={x.requirement} />
        )}
      </div>
    </li>
  );
}

/** A pledge or an evaluation item: listed with its quote, not checked. */
function PaperItem({ req, tag }: { req: Requirement; tag: string }) {
  return (
    <li className="check check--paper">
      <span className="status-icon status-icon--paper" aria-hidden="true">
        <FileText aria-hidden="true" size={14} strokeWidth={2.4} />
      </span>
      <div className="check__body">
        <p className="check__title">
          {req.title}
          <span className="check__status check__status--paper">{tag}</span>
        </p>
        <SourceQuote req={req} />
      </div>
    </li>
  );
}

/** The files behind the "읽지 못한 첨부 문서" check, each with its reason and a link to open it. */
function UnreadFileList({ files }: { files: readonly FileRow[] }) {
  return (
    <ul className="check__files" aria-label="자동으로 읽지 못한 첨부">
      {files.map((f) => (
        <li key={f.key}>
          {f.href ? (
            <a href={f.href} target="_blank" rel="noopener noreferrer">
              {f.name || "첨부 문서"}
              <span className="sr-only">(새 창)</span>
            </a>
          ) : (
            <span>{f.name || "첨부 문서"}</span>
          )}
          {f.read?.reason && <span className="check__file-reason">{f.read.reason}</span>}
        </li>
      ))}
    </ul>
  );
}
