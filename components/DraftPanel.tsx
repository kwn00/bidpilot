"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Copy, Download, RotateCcw, Sparkles, Square } from "lucide-react";
import type { MatchResult, Profile } from "@/lib/domain/types";
import { Markdown } from "./Markdown";
import { fileStem, templateDraft } from "./drafts";
import { copyText, downloadText, useAiStream } from "./ai";
import { useAppInfo, useToast } from "./app-context";

export function DraftPanel({ match, profile }: { match: MatchResult; profile: Profile }) {
  const notify = useToast();
  const { aiConfigured } = useAppInfo();
  const base = useMemo(() => templateDraft(match, profile), [match, profile]);
  const ai = useAiStream("/api/ai/draft");
  const [showAi, setShowAi] = useState(false);
  const hasAi = showAi && ai.text.length > 0;
  const shown = hasAi ? ai.text : base;
  const isNeg = match.bid.method === "negotiation";
  // The routes read notices from live data only, so a fictional notice cannot be sent.
  const canAsk = aiConfigured && match.bid.source === "live";

  const onGenerate = () => {
    setShowAi(true);
    void ai.run({ bidId: match.bid.id, profile });
  };

  const onCopy = async () => {
    notify((await copyText(shown)) ? "초안을 복사했어요." : "이 화면에서는 복사가 막혀 있어요. .md 저장을 사용해 주세요.");
  };

  const onSave = () => {
    const name = `${fileStem(match.bid.no)}_${isNeg ? "제안서목차" : "준비목록"}.md`;
    notify(downloadText(name, shown) ? "파일을 저장했어요." : "파일을 저장하지 못했어요. 복사 버튼을 사용해 주세요.");
  };

  return (
    <div className="draft">
      <div className="draft__bar">
        <p className="draft__source">
          {hasAi ? (
            <>
              <Sparkles aria-hidden="true" size={14} /> Claude가 다듬은 초안 · 사실은 원문으로 확인하세요
            </>
          ) : (
            <>공고와 회사 프로필로 만든 기본 초안</>
          )}
        </p>
        <div className="draft__actions">
          {canAsk && !ai.busy && (
            <button type="button" className="btn btn--accent btn--sm" onClick={onGenerate}>
              <Sparkles aria-hidden="true" size={15} /> {hasAi ? "다시 다듬기" : "Claude로 다듬기"}
            </button>
          )}
          {ai.busy && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={ai.stop}>
              <Square aria-hidden="true" size={14} /> 멈추기
            </button>
          )}
          {hasAi && !ai.busy && (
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
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCopy} disabled={ai.busy}>
            <Copy aria-hidden="true" size={14} /> 복사
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onSave} disabled={ai.busy}>
            <Download aria-hidden="true" size={14} /> .md 저장
          </button>
        </div>
      </div>

      <div className="draft__doc" aria-live="polite" aria-busy={ai.busy}>
        {ai.state === "thinking" && showAi ? (
          <p className="draft__thinking">
            <span className="pulse" aria-hidden="true" /> Claude가 공고와 프로필을 읽고 있어요…
          </p>
        ) : (
          <Markdown source={shown} />
        )}
      </div>
      {ai.error && (
        <p className="form-msg form-msg--warn">
          {ai.error}
          {ai.needsLogin && (
            <>
              {" "}
              <Link href="/login" className="link">
                로그인
              </Link>
            </>
          )}
        </p>
      )}
      {!aiConfigured && <p className="draft__hint">Claude 연결이 설정되면 이 초안을 공고에 맞게 다듬을 수 있어요.</p>}
      {aiConfigured && !canAsk && <p className="draft__hint">가상 데이터 공고라 Claude로 다듬을 수 없어요. 기본 초안은 그대로 쓸 수 있어요.</p>}
    </div>
  );
}
