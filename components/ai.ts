"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Profile } from "@/lib/domain/types";

// Client side of the Claude features. The server routes (/api/ai/draft,
// /api/ai/memo) hold the API key, build the prompt from the notice and the
// profile, and stream plain text back. Without them the deterministic
// template in drafts.ts stays on screen.

export type GenState = "idle" | "thinking" | "streaming" | "done" | "error";
export type AiEndpoint = "/api/ai/draft" | "/api/ai/memo";

export const AI_LOGIN_COPY = "로그인하면 Claude로 다듬을 수 있어요.";
const STOPPED_COPY = "생성을 멈췄어요.";
const DROPPED_COPY = "연결이 끊겨 생성을 마치지 못했어요. 기본 초안은 그대로 쓸 수 있어요.";

/** Copy for a failed response. Short plain-text or `{ error }` bodies from our own routes are shown as they are. */
async function failureCopy(res: Response): Promise<string> {
  let detail = "";
  try {
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("application/json")) {
      const body = (await res.json()) as { error?: unknown; message?: unknown };
      const msg = typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : "";
      detail = msg;
    } else if (type.includes("text/plain")) {
      detail = await res.text();
    }
  } catch {
    detail = "";
  }
  detail = detail.trim();
  if (detail && detail.length <= 200 && !/[<>{}]/.test(detail)) return detail;
  switch (res.status) {
    case 404:
      return "공고를 찾지 못해 초안을 만들지 못했어요.";
    case 413:
      return "보낼 내용이 너무 길어요. 프로필의 실적을 줄여 다시 시도해 주세요.";
    case 429:
      return "요청이 많아 잠시 멈췄어요. 1~2분 뒤에 다시 눌러 주세요.";
    case 503:
      return "지금은 Claude를 쓸 수 없어요. 기본 초안을 그대로 사용하세요.";
    default:
      return `Claude가 답하지 못했어요(오류 ${res.status}). 기본 초안을 그대로 사용하세요.`;
  }
}

/** Streams a POST /api/ai/* answer into state. `stop()` keeps what arrived so far. */
export function useAiStream(endpoint: AiEndpoint) {
  const [state, setState] = useState<GenState>("idle");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const ctl = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      const c = ctl.current;
      ctl.current = null;
      c?.abort();
    },
    [],
  );

  const run = useCallback(
    async (body: { bidId: string; profile: Profile }) => {
      ctl.current?.abort();
      const c = new AbortController();
      ctl.current = c;
      const live = () => ctl.current === c;
      setError(null);
      setNeedsLogin(false);
      setText("");
      setState("thinking");
      let acc = "";
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/plain" },
          body: JSON.stringify(body),
          signal: c.signal,
          cache: "no-store",
        });
        if (!res.ok) {
          const copy = res.status === 401 ? AI_LOGIN_COPY : await failureCopy(res);
          if (!live()) return;
          setNeedsLogin(res.status === 401);
          setError(copy);
          setState("error");
          return;
        }
        if (!res.body) {
          acc = await res.text();
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!live()) {
              void reader.cancel();
              return;
            }
            acc += decoder.decode(value, { stream: true });
            if (acc) {
              setState("streaming");
              setText(acc);
            }
          }
          acc += decoder.decode();
        }
        if (!live()) return;
        if (acc.trim()) {
          setText(acc);
          setState("done");
        } else {
          setText("");
          setState("error");
          setError("Claude가 빈 답변을 보냈어요. 다시 시도해 주세요.");
        }
      } catch {
        if (!live()) return;
        const stopped = c.signal.aborted;
        if (acc.trim()) {
          setText(acc);
          setState("done");
        } else {
          setText("");
          setState(stopped ? "idle" : "error");
        }
        setError(stopped ? STOPPED_COPY : DROPPED_COPY);
      }
    },
    [endpoint],
  );

  const stop = useCallback(() => ctl.current?.abort(), []);

  const reset = useCallback(() => {
    const c = ctl.current;
    ctl.current = null;
    c?.abort();
    setText("");
    setError(null);
    setNeedsLogin(false);
    setState("idle");
  }, []);

  return { state, text, error, needsLogin, busy: state === "thinking" || state === "streaming", run, stop, reset };
}

/** Where temporary elements go: inside an open modal <dialog> (the rest of the page is inert), else <body>. */
function hostFor(): HTMLElement {
  const active = document.activeElement;
  return (active instanceof HTMLElement && active.closest("dialog[open]")) || document.body;
}

/** Copy text; falls back to a hidden textarea when the Clipboard API is unavailable or refused. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const ta = document.createElement("textarea");
  try {
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    hostFor().appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
    previous?.focus({ preventScroll: true });
  }
}

/** Save text as a file with a normal Blob download. */
export function downloadText(filename: string, text: string, type = "text/markdown;charset=utf-8"): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    a.style.display = "none";
    hostFor().appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  } catch {
    return false;
  }
}
