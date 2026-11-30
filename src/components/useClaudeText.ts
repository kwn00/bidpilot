import { useCallback, useEffect, useRef, useState } from "react";
import { loadCapability, sampleErrorCopy, type DownloadsCap, type SampleError, type SampleFn } from "../platform/claude";

export type GenState = "idle" | "thinking" | "streaming" | "done" | "error";

/** Streams a Claude answer into state. Resolves capability absence to `available: false`. */
export function useClaudeText() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [state, setState] = useState<GenState>("idle");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const sampleRef = useRef<SampleFn | null>(null);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    loadCapability<SampleFn>("sample").then((s) => {
      if (!alive) return;
      sampleRef.current = s;
      setAvailable(!!s);
    });
    return () => {
      alive = false;
      ctl.current?.abort();
    };
  }, []);

  const run = useCallback(async (prompt: string) => {
    const sample = sampleRef.current;
    if (!sample) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setError(null);
    setText("");
    setState("thinking");
    try {
      const res = await sample(prompt, {
        signal: c.signal,
        cache: false,
        onText: ({ text: t }) => {
          if (ctl.current !== c) return;
          setState("streaming");
          setText(t);
        },
      });
      if (ctl.current !== c) return;
      setText(res.text);
      setState("done");
      setError(res.truncated ? "답변이 길어 중간에 끊겼어요. 필요한 부분만 다시 요청해 보세요." : null);
    } catch (e) {
      if (ctl.current !== c) return;
      const err = e as SampleError;
      setText(err.text ?? "");
      setState(err.text ? "done" : "error");
      if (err.code === "not_granted" || err.code === "sampling_disabled") setAvailable(false);
      setError(sampleErrorCopy(err.code));
    }
  }, []);

  const stop = useCallback(() => ctl.current?.abort(), []);
  const reset = useCallback(() => {
    ctl.current?.abort();
    setText("");
    setError(null);
    setState("idle");
  }, []);

  return { available, state, text, error, run, stop, reset };
}

/** Copy text; resolves false when the host refuses clipboard access. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

let downloadsPromise: Promise<DownloadsCap | null> | null = null;
export function getDownloads(): Promise<DownloadsCap | null> {
  downloadsPromise ??= loadCapability<DownloadsCap>("downloads");
  return downloadsPromise;
}
