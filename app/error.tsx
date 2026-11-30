"use client";

import { useEffect } from "react";
import { clearStoredWorkspace } from "@/components/workspace";

// Last-resort screen for a render error below the root layout: offer a retry,
// and a clean start that forgets this browser's saved profile and watchlist.

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Production builds only carry a digest here, never the server's message.
    const digest = error instanceof Error && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
    console.error("[bidpilot] render error", digest);
  }, [error]);

  return (
    <div className="crash">
      <h1 className="page__title" tabIndex={-1}>
        화면을 그리는 중 문제가 생겼어요
      </h1>
      <p className="page__lede">
        잠시 뒤 다시 시도해 주세요. 이 브라우저에 저장한 프로필이 이 버전과 맞지 않을 수도 있어요. 그럴 때는 저장한 값을 지우고 다시 시작하면 대부분
        해결됩니다.
      </p>
      <div className="crash__actions">
        <button type="button" className="btn btn--accent" onClick={() => retry()}>
          다시 시도
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            clearStoredWorkspace();
            window.location.assign("/");
          }}
        >
          저장한 값 지우고 다시 시작
        </button>
      </div>
    </div>
  );
}
