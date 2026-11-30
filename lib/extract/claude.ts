import "server-only";

// One structured-output Claude call per notice: documents in, eligibility
// requirements out (schema.ts). Model: BIDPILOT_EXTRACT_MODEL, default
// claude-haiku-5-5 (the owner's plan uses Haiku for extraction).
//
// - The static system prompt carries cache_control, so repeated runs read it
//   from the prompt cache.
// - output_config.format constrains the answer to OUTPUT_SCHEMA; we still
//   parse and validate it ourselves (schema.ts) and verify every quote.
// - Refusals, max_tokens stops, invalid JSON and API errors come back as
//   { ok: false, error } for extraction_meta.error. `stopRun` tells the job
//   to stop calling the API for the rest of this run (bad key, unknown
//   model, rate limit, overload).
// Claude Haiku 5.5 has no server-side refusal fallback, so none is requested.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { OUTPUT_SCHEMA } from "./schema";
import { SYSTEM_PROMPT } from "./prompt";

export const DEFAULT_EXTRACT_MODEL = "claude-haiku-5-5";

export function extractModel(env: { [key: string]: string | undefined } = process.env): string {
  return env.BIDPILOT_EXTRACT_MODEL?.trim() || DEFAULT_EXTRACT_MODEL;
}

/** The part of the SDK client this module uses (tests pass a fake). */
export type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

export interface ClaudeUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type ClaudeExtraction =
  | { ok: true; value: unknown; model: string; usage: ClaudeUsage; stopReason: string }
  | { ok: false; error: string; model: string; usage?: ClaudeUsage; stopReason?: string; stopRun?: boolean; fatal?: boolean };

let shared: Anthropic | null = null;

/** The SDK client (reads ANTHROPIC_API_KEY from the environment). */
export function anthropicClient(): Anthropic {
  // The job passes its own deadline as an abort signal; this bounds one attempt.
  shared ??= new Anthropic({ maxRetries: 1, timeout: 90_000 });
  return shared;
}

export function anthropicConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

function usageOf(u: Anthropic.Usage | undefined): ClaudeUsage {
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cacheRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
  };
}

/**
 * A short, secret-free description of an SDK error. `stopRun`: later calls in
 * this run would fail the same way (leave the remaining notices for the next
 * run). `fatal`: configuration is wrong (key, model), so the run is an error.
 */
export function describeApiError(err: unknown): { error: string; stopRun: boolean; fatal?: boolean } {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { error: `Claude API 인증 실패(HTTP ${err.status}). ANTHROPIC_API_KEY 확인`, stopRun: true, fatal: true };
  }
  if (err instanceof Anthropic.NotFoundError) return { error: "Claude API: 모델을 찾지 못함(BIDPILOT_EXTRACT_MODEL 확인)", stopRun: true, fatal: true };
  if (err instanceof Anthropic.APIUserAbortError) return { error: "작업 시간 한도로 중단", stopRun: true };
  if (err instanceof Anthropic.RateLimitError) return { error: "Claude API 요청 한도 초과(HTTP 429)", stopRun: true };
  if (err instanceof Anthropic.BadRequestError) return { error: `Claude API 요청 오류(HTTP 400): ${err.message.slice(0, 200)}`, stopRun: false };
  if (err instanceof Anthropic.APIConnectionError) return { error: "Claude API 연결 실패", stopRun: true };
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 0;
    return { error: `Claude API 오류(HTTP ${status || "?"})`, stopRun: status >= 500 || status === 0 };
  }
  return { error: `Claude 호출 실패: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`, stopRun: false };
}

/** Run the extraction call for one notice's user message. Never throws. */
export async function extractWithClaude(
  userText: string,
  options: { client?: MessagesClient; model?: string; signal?: AbortSignal } = {},
): Promise<ClaudeExtraction> {
  const model = options.model ?? extractModel();
  const client = options.client ?? anthropicClient();
  let response: Anthropic.Message;
  try {
    response = await client.messages.create(
      {
        model,
        max_tokens: 16_000,
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: userText }],
        output_config: { effort: "medium", format: zodOutputFormat(OUTPUT_SCHEMA) },
      },
      { signal: options.signal },
    );
  } catch (err) {
    return { ok: false, model, ...describeApiError(err) };
  }

  const usage = usageOf(response.usage);
  const stopReason = response.stop_reason ?? "unknown";
  if (stopReason === "refusal") {
    const category = response.stop_details?.category ?? "unknown";
    return { ok: false, model, usage, stopReason, error: `Claude가 이 문서의 처리를 거절함(${category})` };
  }
  if (stopReason === "max_tokens") return { ok: false, model, usage, stopReason, error: "출력 길이 한도에 걸려 결과가 잘림" };

  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text.trim()) return { ok: false, model, usage, stopReason, error: "Claude가 빈 결과를 반환함" };
  try {
    return { ok: true, model: response.model ?? model, usage, stopReason, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, model, usage, stopReason, error: "Claude 결과가 올바른 JSON이 아님" };
  }
}
