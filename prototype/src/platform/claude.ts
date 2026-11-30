// Thin, typed wrappers over the claude.ai artifact runtime (`window.claude.use`).
// Every capability may be absent (local dev, a non-Claude host, a declined
// permission), so each helper resolves null instead of throwing.

export interface SampleMessage {
  role: "user" | "assistant";
  content: string;
}

export interface SampleOptions {
  onText?: (u: { text: string; delta: string }) => void;
  signal?: AbortSignal;
  modelTier?: "default" | "complex" | "quick";
  cache?: boolean | { gcTime?: number; refresh?: boolean };
}

export interface SampleError {
  code: string;
  message: string;
  text?: string;
}

export type SampleFn = ((
  input: string | SampleMessage[],
  options?: SampleOptions,
) => Promise<{ text: string; truncated: boolean }>) & {
  json: <T = unknown>(input: string | SampleMessage[], options?: SampleOptions) => Promise<T>;
};

export interface DocSnapshot {
  exists: boolean;
  data(): { [k: string]: unknown } | undefined;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

export interface DocRef {
  get(): Promise<DocSnapshot>;
  set(data: { [k: string]: unknown }): Promise<void>;
  onSnapshot(next: (s: DocSnapshot) => void, error?: (e: { code: string }) => void): () => void;
}

export interface Db {
  doc(path: string): DocRef;
}

export interface UserCap {
  id(): Promise<string | null>;
}

export interface DownloadsCap {
  save(req: { filename: string; data: string | Blob }): Promise<{ status: "saved" | "delivered" }>;
}

interface ClaudeRuntime {
  use(name: string): Promise<unknown>;
}

declare global {
  interface Window {
    claude?: ClaudeRuntime;
  }
}

export async function loadCapability<T>(name: string): Promise<T | null> {
  try {
    const rt = window.claude;
    if (!rt || typeof rt.use !== "function") return null;
    const ns = await rt.use(name);
    return (ns ?? null) as T | null;
  } catch {
    return null;
  }
}

/** Human copy for a sample() failure. */
export function sampleErrorCopy(code: string): string {
  switch (code) {
    case "not_granted":
    case "sampling_disabled":
    case "capability_disabled":
    case "capability_removed":
    case "not_declared":
      return "이 화면에서는 Claude를 쓸 수 없어요. 기본 초안을 그대로 사용하세요.";
    case "rate_limited":
      return "요청이 많아 잠시 멈췄어요. 1~2분 뒤에 다시 눌러 주세요.";
    case "session_expired":
      return "로그인이 만료됐어요. claude.ai에 다시 로그인한 뒤 시도해 주세요.";
    case "refused":
      return "Claude가 이 요청에 답하지 않았어요. 요청 내용을 바꿔 다시 시도해 주세요.";
    case "prompt_too_large":
      return "보낼 내용이 너무 길어요. 범위를 줄여 다시 시도해 주세요.";
    case "cancelled":
      return "생성을 멈췄어요.";
    default:
      return "연결이 끊겨 생성을 마치지 못했어요. 다시 시도해 주세요.";
  }
}
