"use client";

import { useMemo, useState } from "react";
import { CheckCheck, Copy, Download, Sparkles, Square, Stamp } from "lucide-react";
import type { MatchResult, Profile } from "@/lib/domain/types";
import { VERDICT_LABEL } from "@/lib/domain/match";
import { formatWon, fullDate, fullDateTime, kstParts } from "@/lib/domain/format";
import { fileStem, memoBidLine, memoDocNo, memoMarkdown, memoOpinion, memoSchedule, scheduleWhen, type BidPlan } from "./drafts";
import { copyText, downloadText, useAiStream } from "./ai";
import { useAppInfo, useToast } from "./app-context";
import { LoginLink } from "./account";
import { Modal } from "./controls";
import { StatusIcon } from "./primitives";
import { methodLabel } from "./labels";

const APPROVERS = ["담당", "팀장", "대표"] as const;

/** The 품의서 dialog. The body mounts on first open, so its dates are the viewer's "today". */
export function ApprovalMemo({
  open,
  onClose,
  match,
  profile,
  plan,
}: {
  open: boolean;
  onClose: () => void;
  match: MatchResult;
  profile: Profile;
  /** What the price tool on the page is set to (투찰금액 or 투찰률). */
  plan?: BidPlan;
}) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const ai = useAiStream("/api/ai/memo");
  const close = () => {
    ai.stop();
    onClose();
  };
  return (
    <Modal open={open} onClose={close} title="입찰 참여 품의서" wide>
      {opened && <MemoBody match={match} profile={profile} ai={ai} plan={plan ?? {}} />}
    </Modal>
  );
}

function MemoBody({
  match,
  profile,
  ai,
  plan,
}: {
  match: MatchResult;
  profile: Profile;
  ai: ReturnType<typeof useAiStream>;
  plan: BidPlan;
}) {
  const notify = useToast();
  const { aiConfigured } = useAppInfo();
  const { bid } = match;
  const [signed, setSigned] = useState(0);
  const [now] = useState(() => new Date());
  const baseOpinion = useMemo(() => memoOpinion(match, profile), [match, profile]);
  const opinion = ai.text || baseOpinion;
  const docNo = memoDocNo(bid.no, now);
  const today = fullDate(now);
  const { month, day } = kstParts(now);
  const signDate = `${month}.${day}`;
  const done = signed >= APPROVERS.length;

  const sign = () => {
    if (done) return;
    const who = APPROVERS[signed];
    setSigned(signed + 1);
    notify(`${who} 결재를 표시했어요.`);
  };

  const bidLine = memoBidLine(bid, plan);
  const schedule = useMemo(() => memoSchedule(bid, now), [bid, now]);

  const md = () => memoMarkdown(match, profile, opinion, docNo, now, plan);

  const onCopy = async () =>
    notify((await copyText(md())) ? "품의서를 복사했어요." : "이 화면에서는 복사가 막혀 있어요. .md 저장을 사용해 주세요.");

  const onSave = () =>
    notify(downloadText(`품의서_${fileStem(bid.no)}.md`, md()) ? "품의서를 저장했어요." : "파일을 저장하지 못했어요. 복사 버튼을 사용해 주세요.");

  return (
    <>
      <div className="memo-tools">
        <button
          type="button"
          className={`btn btn--sm ${done ? "btn--ghost is-done" : "btn--accent"}`}
          onClick={sign}
          aria-disabled={done}
        >
          {done ? <CheckCheck aria-hidden="true" size={15} /> : <Stamp aria-hidden="true" size={15} />}
          {done ? "결재 완료" : `${APPROVERS[signed]} 결재`}
        </button>
        {aiConfigured && bid.source === "live" && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={ai.busy ? ai.stop : () => void ai.run({ bidId: bid.id, profile })}
          >
            {ai.busy ? <Square aria-hidden="true" size={14} /> : <Sparkles aria-hidden="true" size={15} />}
            {ai.busy ? "멈추기" : "Claude로 의견 다듬기"}
          </button>
        )}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCopy} disabled={ai.busy}>
          <Copy aria-hidden="true" size={14} /> 복사
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onSave} disabled={ai.busy}>
          <Download aria-hidden="true" size={14} /> .md 저장
        </button>
      </div>

      <article className="memo" aria-label="품의서 미리보기">
        <header className="memo__head">
          <div>
            <p className="memo__org">{profile.companyName}</p>
            <h3 className="memo__title">입찰 참여 품의서</h3>
            <p className="memo__meta mono">
              {docNo} · 기안 {today}
            </p>
          </div>
          <table className="approval" aria-label="결재란">
            <tbody>
              <tr>
                <th rowSpan={3} scope="rowgroup" className="approval__side">
                  결재
                </th>
                {APPROVERS.map((a) => (
                  <th key={a} scope="col">
                    {a}
                  </th>
                ))}
              </tr>
              <tr>
                {APPROVERS.map((a, i) => (
                  <td key={a} className="approval__seal">
                    {i < signed ? (
                      <span className={`seal seal--${i}`} role="img" aria-label={`${a} 결재함`}>
                        {a === "대표" ? "승인" : "확인"}
                      </span>
                    ) : (
                      <span className="sr-only">미결재</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr className="approval__date">
                {APPROVERS.map((a, i) => (
                  <td key={a} className="mono">
                    {i < signed ? signDate : ""}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </header>

        <p className="memo__lead">아래와 같이 입찰 참여를 품의하오니 검토 후 재가하여 주시기 바랍니다.</p>
        <p className="memo__below" aria-hidden="true">
          아 래
        </p>

        <table className="memo__table">
          <tbody>
            <tr>
              <th scope="row">사업명</th>
              <td>{bid.title}</td>
            </tr>
            <tr>
              <th scope="row">발주기관</th>
              <td>
                {bid.agency}
                {bid.demandAgency && bid.demandAgency !== bid.agency && ` (수요기관 ${bid.demandAgency})`}
              </td>
            </tr>
            <tr>
              <th scope="row">공고번호</th>
              <td className="mono">
                {bid.no}-{bid.ord}
              </td>
            </tr>
            <tr>
              <th scope="row">추정가격</th>
              <td className="num">{bid.estPrice === null ? "미공개" : `${formatWon(bid.estPrice)} (VAT 제외)`}</td>
            </tr>
            <tr>
              <th scope="row">계약방법</th>
              <td>
                {methodLabel(bid)}
                {bid.ratio && ` · 기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price}`}
              </td>
            </tr>
            <tr>
              <th scope="row">입찰 마감</th>
              <td className="num">{fullDateTime(bid.closeAt)}</td>
            </tr>
            {bidLine && (
              <tr>
                <th scope="row">투찰 기준(안)</th>
                <td className="num">{bidLine}</td>
              </tr>
            )}
            <tr>
              <th scope="row">판정</th>
              <td>
                <strong className={`memo__verdict memo__verdict--${match.verdict}`}>{VERDICT_LABEL[match.verdict]}</strong>
              </td>
            </tr>
          </tbody>
        </table>

        <h4 className="memo__h">준비 일정</h4>
        <table className="memo__table">
          <tbody>
            {schedule.map((s) => (
              <tr key={`${s.label}-${s.at}`}>
                <th scope="row">{s.label}</th>
                <td className="num">{scheduleWhen(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h4 className="memo__h">참가자격 검토</h4>
        <ul className="memo__checks">
          {match.checks.map((c) => (
            <li key={c.requirement.id}>
              <StatusIcon status={c.status} />
              <span>
                <strong>{c.requirement.title}</strong> {c.note}
              </span>
            </li>
          ))}
        </ul>

        {match.paperwork.length > 0 && (
          <>
            <h4 className="memo__h">제출할 서약·확약서</h4>
            <ul className="memo__checks">
              {match.paperwork.map((r) => (
                <li key={r.id}>
                  <span>{r.title}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        <h4 className="memo__h">검토 의견</h4>
        <p className="memo__opinion" aria-live="polite" aria-busy={ai.busy}>
          {ai.state === "thinking" ? "Claude가 의견을 쓰고 있어요…" : opinion}
        </p>
        {ai.error && (
          <p className="form-msg form-msg--warn">
            {ai.error}
            {ai.needsLogin && (
              <>
                {" "}
                <LoginLink className="link">로그인</LoginLink>
              </>
            )}
          </p>
        )}
        <p className="memo__fine">입찰파일럿의 판정은 참고 자료입니다. 공고 원문과 첨부 문서를 확인한 뒤 결재하세요.</p>
      </article>
    </>
  );
}
