import { useMemo, useState } from "react";
import { Copy, Download, RotateCcw, Sparkles, Square } from "lucide-react";
import type { MatchResult, Profile } from "../engine/types";
import { Markdown } from "./Markdown";
import { draftPrompt, templateDraft } from "./drafts";
import { copyText, getDownloads, useClaudeText } from "./useClaudeText";

export function DraftPanel({
  match,
  profile,
  notify,
}: {
  match: MatchResult;
  profile: Profile;
  notify: (msg: string) => void;
}) {
  const base = useMemo(() => templateDraft(match, profile), [match, profile]);
  const ai = useClaudeText();
  const [showAi, setShowAi] = useState(false);
  const busy = ai.state === "thinking" || ai.state === "streaming";
  const shown = showAi && ai.text ? ai.text : base;
  const isNeg = match.bid.method === "negotiation";

  const onGenerate = () => {
    setShowAi(true);
    void ai.run(draftPrompt(match, profile));
  };

  const onCopy = async () => {
    notify((await copyText(shown)) ? "초안을 복사했어요." : "이 화면에서는 복사가 막혀 있어요. 본문을 길게 눌러 선택해 주세요.");
  };

  const onSave = async () => {
    const dl = await getDownloads();
    if (!dl) {
      notify("이 화면에서는 파일 저장을 쓸 수 없어요. 복사 버튼을 사용해 주세요.");
      return;
    }
    try {
      await dl.save({ filename: `${match.bid.no}_${isNeg ? "제안서목차" : "적격심사준비"}.md`, data: shown });
      notify("파일을 저장했어요.");
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== "declined") notify("파일을 저장하지 못했어요. 복사 버튼을 사용해 주세요.");
    }
  };

  return (
    <div className="draft">
      <div className="draft__bar">
        <p className="draft__source">
          {showAi && ai.text ? (
            <>
              <Sparkles aria-hidden="true" size={14} /> Claude가 다듬은 초안 · 사실은 원문으로 확인하세요
            </>
          ) : (
            <>공고와 회사 프로필로 만든 기본 초안</>
          )}
        </p>
        <div className="draft__actions">
          {ai.available && !busy && (
            <button type="button" className="btn btn--accent btn--sm" onClick={onGenerate}>
              <Sparkles aria-hidden="true" size={15} /> {showAi && ai.text ? "다시 다듬기" : "Claude로 다듬기"}
            </button>
          )}
          {busy && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={ai.stop}>
              <Square aria-hidden="true" size={14} /> 멈추기
            </button>
          )}
          {showAi && ai.text && !busy && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                setShowAi(false);
                ai.reset();
              }}
            >
              <RotateCcw aria-hidden="true" size={14} /> 기본 초안
            </button>
          )}
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCopy} disabled={busy}>
            <Copy aria-hidden="true" size={14} /> 복사
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onSave} disabled={busy}>
            <Download aria-hidden="true" size={14} /> .md 저장
          </button>
        </div>
      </div>

      <div className="draft__doc" aria-live="polite" aria-busy={busy}>
        {ai.state === "thinking" && showAi ? (
          <p className="draft__thinking">
            <span className="pulse" aria-hidden="true" /> Claude가 공고와 프로필을 읽고 있어요…
          </p>
        ) : (
          <Markdown source={shown} />
        )}
      </div>
      {ai.error && <p className="form-msg form-msg--warn">{ai.error}</p>}
      {ai.available === false && (
        <p className="draft__hint">claude.ai에서 이 페이지를 열고 Claude 사용을 허용하면 초안을 다듬을 수 있어요.</p>
      )}
    </div>
  );
}
