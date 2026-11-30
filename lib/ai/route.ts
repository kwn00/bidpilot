import "server-only";

// Shared POST handler for the Claude writing routes:
//   /api/ai/draft  제안서 목차 / 준비 목록 (Korean Markdown)
//   /api/ai/memo   품의서 검토 의견 (one paragraph)
// Request: { bidId, profile }. Response: text/plain, streamed.
//
// These routes spend the owner's Anthropic credit, so in order:
//   503  ANTHROPIC_API_KEY missing
//   403  cross-site request (Origin from another host)
//   401  no signed-in Supabase user (auth.getUser, verified by Supabase Auth)
//   413 / 400  body over 256 KiB, not JSON, bad bidId, invalid profile
//   404  the notice is not in the live data (the bid is always loaded here
//        from Supabase, never taken from the client, and never from the demo
//        set, even while the pages show demo notices); 503 when it cannot be loaded
//   429  today's per-user limit (smaller for an account younger than 7 days)
//        or the service-wide daily cap is used up
//        (usage.ts, 0003_ai_usage.sql, 0004_feed_jobs_limits.sql)
//   then the model runs. Errors before the first word map to 429 / 503 / 502
//   with a short Korean `{ error }` the client shows as is; once text has
//   started, a short note is appended instead (refusal, length cap, drop).
//
// Length: the answers are short documents (draft ~900자, memo 4~5문장), so
// max_tokens stays small (thinking counts against it too), and a wall-clock
// guard ends the stream before the route's maxDuration (120 s), so a long
// answer always ends with the length note instead of being cut by the platform.
//
// Model: BIDPILOT_WRITE_MODEL, default claude-sonnet-5-5 (the owner's plan).
// Server-side refusal fallback is on (`fallbacks: "default"`): on a policy
// decline the API continues on Anthropic's recommended fallback model inside
// the same stream. Remove FALLBACK_* below to turn it off.

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { BID_ID_PATTERN } from "../domain/ids";
import type { Bid, Profile } from "../domain/types";
import { matchBid } from "../domain/match";
import { parseProfileInput } from "../data/profile-schema";
import { NEW_ACCOUNT_DAYS, consumeAiCall, type QuotaResult, type QuotaUser } from "./usage";
import { draftPrompt, memoPrompt, type WritePrompt } from "./prompts";

export type AiKind = "draft" | "memo";

export const DEFAULT_WRITE_MODEL = "claude-sonnet-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * Output cap per answer, thinking included. The draft prompt asks for about
 * 900 Korean characters (roughly 1,000-1,500 tokens) and the memo for one
 * paragraph; the rest is room for adaptive thinking at effort "medium".
 */
export const MAX_TOKENS: { [K in AiKind]: number } = { draft: 5_000, memo: 4_000 };

/** Stop streaming this long after the request to Claude starts: the routes' maxDuration is 120 s. */
export const STREAM_DEADLINE_MS = 100_000;

export function writeModel(env: { [key: string]: string | undefined } = process.env): string {
  return env.BIDPILOT_WRITE_MODEL?.trim() || DEFAULT_WRITE_MODEL;
}

export const COPY = {
  unavailable: "지금은 Claude를 쓸 수 없어요. 기본 초안을 그대로 사용하세요.",
  login: "로그인하면 Claude로 다듬을 수 있어요.",
  forbidden: "이 화면에서 보낸 요청만 처리할 수 있어요.",
  tooLarge: "보낼 내용이 너무 길어요. 프로필의 실적을 줄여 다시 시도해 주세요.",
  badRequest: "요청 형식이 올바르지 않아요. 화면을 새로 고친 뒤 다시 시도해 주세요.",
  notFound: "공고를 찾지 못해 초안을 만들지 못했어요.",
  loadFailed: "공고를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  limit: (n: number) => `오늘 Claude 사용 한도(${n}회)를 모두 썼어요. 내일 다시 시도해 주세요.`,
  newAccountLimit: (n: number) =>
    `가입한 지 ${NEW_ACCOUNT_DAYS}일이 안 된 계정은 하루 ${n}회까지 Claude를 쓸 수 있어요. 오늘 한도를 모두 썼으니 내일 다시 시도해 주세요.`,
  globalLimit: "오늘 서비스 전체 사용 한도에 도달했어요. 기본 초안을 그대로 쓰거나 내일 다시 시도해 주세요.",
  rateLimited: "요청이 많아 잠시 멈췄어요. 1~2분 뒤에 다시 눌러 주세요.",
  busy: "Claude가 잠시 응답하지 않아요. 잠시 뒤 다시 시도해 주세요.",
  refused: "Claude가 이 요청에 답하지 않았어요. 기본 초안을 그대로 사용하세요.",
  empty: "Claude가 빈 답변을 보냈어요. 다시 시도해 주세요.",
  failed: "Claude가 답하지 못했어요. 기본 초안을 그대로 사용하세요.",
} as const;

const NOTE = {
  refusal: "\n\n(Claude가 답변을 끝까지 쓰지 못했어요. 기본 초안과 함께 확인해 주세요.)",
  maxTokens: "\n\n(답변이 길어 중간에 끊겼어요.)",
  dropped: "\n\n(연결이 끊겨 답변을 끝까지 받지 못했어요.)",
} as const;

type StreamClient = { beta: { messages: Pick<Anthropic["beta"]["messages"], "stream"> } };

export interface AiDeps {
  configured: () => boolean;
  /** The signed-in user (id and Auth's created_at), or null. */
  user: () => Promise<QuotaUser | null>;
  loadBid: (id: string) => Promise<Bid | null>;
  consume: (user: QuotaUser, now: Date) => Promise<QuotaResult>;
  client: () => StreamClient;
  now: () => Date;
  model: () => string;
}

const bodySchema = z.object({
  bidId: z.string().trim().regex(BID_ID_PATTERN),
  profile: z.unknown(),
});

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" } as const;

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

/** Same-origin check for browsers that send Origin; requests without one (curl, same-origin GET) pass to the auth check. */
function crossSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return !host || new URL(origin).host !== host.split(",")[0].trim();
  } catch {
    return true;
  }
}

async function readBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, response: jsonError(413, COPY.tooLarge) };
  if (!request.body) return { ok: false, response: jsonError(400, COPY.badRequest) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, response: jsonError(413, COPY.tooLarge) };
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonError(400, COPY.badRequest) };
  }
}

function apiErrorResponse(err: unknown): Response {
  if (err instanceof Anthropic.APIUserAbortError) return new Response(null, { status: 499, headers: NO_STORE });
  if (err instanceof Anthropic.RateLimitError) return jsonError(429, COPY.rateLimited);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError || err instanceof Anthropic.NotFoundError) {
    console.error(`[ai] Claude API configuration error (HTTP ${err.status}); check ANTHROPIC_API_KEY and BIDPILOT_WRITE_MODEL`);
    return jsonError(503, COPY.unavailable);
  }
  if (err instanceof Anthropic.APIConnectionError) return jsonError(503, COPY.busy);
  if (err instanceof Anthropic.APIError) {
    console.error(`[ai] Claude API error (HTTP ${err.status ?? "?"})`);
    return (err.status ?? 0) >= 500 ? jsonError(503, COPY.busy) : jsonError(502, COPY.failed);
  }
  console.error(`[ai] generation failed: ${err instanceof Error ? err.name : "unknown error"}`);
  return jsonError(502, COPY.failed);
}

type Event = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;

const textOf = (e: Event): string | null => (e.type === "content_block_delta" && e.delta.type === "text_delta" ? e.delta.text : null);

function tailNote(stopReason: string | null | undefined): string {
  if (stopReason === "refusal") return NOTE.refusal;
  if (stopReason === "max_tokens") return NOTE.maxTokens;
  return "";
}

/**
 * Stream the model's text. Waits for the first words so early failures still
 * get a proper status. After `limits.deadlineMs` the stream is stopped and
 * ends with the length note, like a max_tokens stop.
 */
export async function streamText(
  client: StreamClient,
  model: string,
  prompt: WritePrompt,
  signal?: AbortSignal,
  limits: { maxTokens: number; deadlineMs: number } = { maxTokens: MAX_TOKENS.draft, deadlineMs: STREAM_DEADLINE_MS },
): Promise<Response> {
  const stream = client.beta.messages.stream(
    {
      model,
      max_tokens: limits.maxTokens,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
      output_config: { effort: "medium" },
      betas: [FALLBACK_BETA],
      fallbacks: "default",
    },
    { signal },
  );
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stream.abort();
  }, limits.deadlineMs);
  const settle = () => clearTimeout(timer);
  const events = stream[Symbol.asyncIterator]();

  let first: string | null = null;
  try {
    for (;;) {
      const { done, value } = await events.next();
      if (done) break;
      const t = textOf(value);
      if (t) {
        first = t;
        break;
      }
    }
  } catch (err) {
    settle();
    if (timedOut) return jsonError(503, COPY.busy);
    return apiErrorResponse(err);
  }
  if (first === null) {
    settle();
    const final = await stream.finalMessage().catch(() => null);
    return final?.stop_reason === "refusal" ? jsonError(422, COPY.refused) : jsonError(502, COPY.empty);
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(first));
    },
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await events.next();
          if (done) {
            settle();
            const final = timedOut ? null : await stream.finalMessage().catch(() => null);
            const note = timedOut ? NOTE.maxTokens : tailNote(final?.stop_reason);
            if (note) controller.enqueue(encoder.encode(note));
            controller.close();
            return;
          }
          const t = textOf(value);
          if (t) {
            controller.enqueue(encoder.encode(t));
            return;
          }
        }
      } catch (err) {
        settle();
        if (timedOut) {
          try {
            controller.enqueue(encoder.encode(NOTE.maxTokens));
          } catch {
            /* the client is gone */
          }
        } else if (!(err instanceof Anthropic.APIUserAbortError)) {
          console.error(`[ai] stream ended early: ${err instanceof Error ? err.name : "unknown error"}`);
          try {
            controller.enqueue(encoder.encode(NOTE.dropped));
          } catch {
            /* the client is gone */
          }
        }
        try {
          controller.close();
        } catch {
          /* already closed or cancelled */
        }
      }
    },
    cancel() {
      settle();
      stream.abort();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8", "x-accel-buffering": "no" },
  });
}

const PROMPTS: { [K in AiKind]: (m: ReturnType<typeof matchBid>, p: Profile) => WritePrompt } = {
  draft: draftPrompt,
  memo: memoPrompt,
};

/** The POST handler for one writing route. `deps` replaces I/O in tests. */
export function aiHandler(kind: AiKind, deps: AiDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!deps.configured()) return jsonError(503, COPY.unavailable);
    if (crossSite(request)) return jsonError(403, COPY.forbidden);

    let user: QuotaUser | null;
    try {
      user = await deps.user();
    } catch (err) {
      console.error(`[ai] auth check failed: ${err instanceof Error ? err.name : "unknown error"}`);
      user = null;
    }
    if (!user?.id) return jsonError(401, COPY.login);

    const body = await readBody(request);
    if (!body.ok) return body.response;
    const parsed = bodySchema.safeParse(body.value);
    if (!parsed.success) return jsonError(400, COPY.badRequest);
    const profile = parseProfileInput(parsed.data.profile);
    if (!profile.ok) return jsonError(400, profile.error);

    let bid: Bid | null;
    try {
      bid = await deps.loadBid(parsed.data.bidId);
    } catch (err) {
      console.error(`[ai] loading the notice failed: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
      return jsonError(503, COPY.loadFailed);
    }
    if (!bid) return jsonError(404, COPY.notFound);

    const now = deps.now();
    const quota = await deps.consume(user, now);
    if (!quota.ok) {
      if (quota.reason === "limit") {
        return jsonError(429, quota.newAccount ? COPY.newAccountLimit(quota.limit) : COPY.limit(quota.limit));
      }
      if (quota.reason === "global") return jsonError(429, COPY.globalLimit);
      return jsonError(503, COPY.unavailable);
    }

    const match = matchBid(bid, profile.profile, now);
    return streamText(deps.client(), deps.model(), PROMPTS[kind](match, profile.profile), request.signal, {
      maxTokens: MAX_TOKENS[kind],
      deadlineMs: STREAM_DEADLINE_MS,
    });
  };
}

// ---- production wiring -------------------------------------------------------------

let shared: Anthropic | null = null;

export async function defaultDeps(): Promise<AiDeps> {
  const [{ createClient }, { getLiveSource }] = await Promise.all([import("../supabase/server"), import("../data")]);
  return {
    configured: () => Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    user: async () => {
      const supabase = await createClient();
      if (!supabase) return null;
      const { data, error } = await supabase.auth.getUser();
      return error || !data.user ? null : { id: data.user.id, createdAt: data.user.created_at ?? null };
    },
    // Live notices only: demo notices are fictional and must not reach Claude.
    loadBid: async (id) => {
      const live = await getLiveSource();
      return live ? live.getBid(id) : null;
    },
    consume: (user, now) => consumeAiCall(user, now),
    client: () => (shared ??= new Anthropic({ maxRetries: 1, timeout: 120_000 })),
    now: () => new Date(),
    model: () => writeModel(),
  };
}

/** Route export: `export const POST = aiRoute("draft")`. */
export function aiRoute(kind: AiKind): (request: Request) => Promise<Response> {
  return async (request) => aiHandler(kind, await defaultDeps())(request);
}
