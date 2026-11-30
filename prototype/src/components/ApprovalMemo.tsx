import { useMemo, useState } from "react";
import { Copy, Download, Sparkles, Stamp } from "lucide-react";
import type { MatchResult, Profile } from "../engine/types";
import { STATUS_LABEL, VERDICT_LABEL } from "../engine/match";
import { dateFromOffset, formatWon, fullDate } from "../engine/format";
import { CheckCheck } from "lucide-react";
import { METHOD_LABEL } from "./labels";
import { memoMarkdown, memoOpinion } from "./drafts";
import { copyText, getDownloads, useClaudeText } from "./useClaudeText";
import { Modal, StatusIcon } from "./primitives";

const APPROVERS = ["담당", "팀장", "대표"] as const;

export function ApprovalMemo({
  open,
  onClose,
  match,
  profile,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  match: MatchResult;
  profile: Profile;
  notify: (msg: string) => void;
}) {
  const { bid } = match;
  const [signed, setSigned] = useState(0);
  const baseOpinion = useMemo(() => memoOpinion(match, profile), [match, profile]);
  const ai = useClaudeText();
  const opinion = ai.text || baseOpinion;
  const busy = ai.state === "thinking" || ai.state === "streaming";
  const docNo = `입찰-${new Date().getFullYear()}-${bid.no.slice(-4)}`;
  const today = fullDate(new Date());
  const signDate = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
  const done = signed >= APPROVERS.length;
  const close = () => {
    ai.stop();
    onClose();
  };
  const sign = () => {
    if (done) return;
    const who = APPROVERS[signed];
    setSigned(signed + 1);
    notify(`${who} 결재를 표시했어요.`);
  };

  const askClaude = () =>
    ai.run(
      [
        "당신은 한국 중소 SW 기업의 입찰 담당자입니다. 대표에게 올릴 입찰 참여 품의서의 '검토 의견'을 4~5문장으로 다시 써 주세요.",
        "아래 사실만 사용하고, 없는 사실은 만들지 마세요. 투찰 금액은 정하지 마세요. 평서문 한 문단으로만 답하세요.",
        "",
        `공고: ${bid.title} (${bid.agency}, ${METHOD_LABEL[bid.method]}, 추정가격 ${formatWon(bid.estPrice)})`,
        `판정: ${VERDICT_LABEL[match.verdict]}`,
        ...match.checks.map((c) => `- ${c.requirement.title}: ${STATUS_LABEL[c.status]} (${c.note})`),
        `기본 검토 의견: ${baseOpinion}`,
      ].join("\n"),
    );

  const md = () => memoMarkdown(match, profile, opinion, docNo);

  const onCopy = async () =>
    notify((await copyText(md())) ? "품의서를 복사했어요." : "이 화면에서는 복사가 막혀 있어요. .md 저장을 사용해 주세요.");

  const onSave = async () => {
    const dl = await getDownloads();
    if (!dl) {
      notify("이 화면에서는 파일 저장을 쓸 수 없어요. 복사 버튼을 사용해 주세요.");
      return;
    }
    try {
      await dl.save({ filename: `품의서_${bid.no}.md`, data: md() });
      notify("품의서를 저장했어요.");
    } catch (e) {
      if ((e as { code?: string }).code !== "declined") notify("파일을 저장하지 못했어요. 복사 버튼을 사용해 주세요.");
    }
  };

  return (
    <Modal open={open} onClose={close} title="입찰 참여 품의서" wide>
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
        {ai.available && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={busy ? ai.stop : askClaude}>
            <Sparkles aria-hidden="true" size={15} /> {busy ? "멈추기" : "Claude로 의견 다듬기"}
          </button>
        )}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCopy} disabled={busy}>
          <Copy aria-hidden="true" size={14} /> 복사
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onSave} disabled={busy}>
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
              <td>{bid.agency}</td>
            </tr>
            <tr>
              <th scope="row">공고번호</th>
              <td className="mono">
                {bid.no}-{bid.ord}
              </td>
            </tr>
            <tr>
              <th scope="row">추정가격</th>
              <td className="num">{formatWon(bid.estPrice)} (VAT 제외)</td>
            </tr>
            <tr>
              <th scope="row">계약방법</th>
              <td>
                {METHOD_LABEL[bid.method]}
                {bid.ratio && ` · 기술 ${bid.ratio.tech} : 가격 ${bid.ratio.price}`}
              </td>
            </tr>
            <tr>
              <th scope="row">입찰 마감</th>
              <td className="num">{fullDate(dateFromOffset(bid.closeOffset))}</td>
            </tr>
            <tr>
              <th scope="row">판정</th>
              <td>
                <strong className={`memo__verdict memo__verdict--${match.verdict}`}>{VERDICT_LABEL[match.verdict]}</strong>
              </td>
            </tr>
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

        <h4 className="memo__h">검토 의견</h4>
        <p className="memo__opinion" aria-live="polite" aria-busy={busy}>
          {ai.state === "thinking" ? "Claude가 의견을 쓰고 있어요…" : opinion}
        </p>
        {ai.error && <p className="form-msg form-msg--warn">{ai.error}</p>}
        <p className="memo__fine">입찰파일럿의 판정은 참고 자료입니다. 공고 원문과 첨부 문서를 확인한 뒤 결재하세요.</p>
      </article>
    </Modal>
  );
}
