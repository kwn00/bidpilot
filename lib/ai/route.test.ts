import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { demoProfile, getDemoData } from "../demo";
import { aiHandler, COPY, MAX_BODY_BYTES, writeModel, type AiDeps } from "./route";

const NOW = new Date("2026-11-30T03:00:00Z");
const bid = getDemoData(NOW).bids[0];
const profile = demoProfile(NOW);

type Ev = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;
const delta = (text: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }) as unknown as Ev;
const thinking = { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } } as unknown as Ev;

/** A stand-in for BetaMessageStream: yields events, then finalMessage(). */
function fakeStream(events: Ev[], stopReason = "end_turn", error?: unknown) {
  const abort = vi.fn();
  return {
    abort,
    finalMessage: async () => ({ stop_reason: stopReason }),
    async *[Symbol.asyncIterator]() {
      for (const e of events) yield e;
      if (error) throw error;
    },
  };
}

function deps(over: Partial<AiDeps> & { stream?: ReturnType<typeof fakeStream> } = {}) {
  const stream = over.stream ?? fakeStream([thinking, delta("## 목차"), delta("\n- 항목")]);
  const streamFn = vi.fn(() => stream);
  const d: AiDeps = {
    configured: () => true,
    userId: async () => "user-1",
    loadBid: async (id) => (id === bid.id ? bid : null),
    consume: async () => ({ ok: true, used: 1, limit: 20 }),
    client: () => ({ beta: { messages: { stream: streamFn } } }) as unknown as ReturnType<AiDeps["client"]>,
    now: () => NOW,
    model: () => "claude-sonnet-5-5",
    ...over,
  };
  return { d, streamFn, stream };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://bidpilot.example/api/ai/draft", {
    method: "POST",
    headers: { "content-type": "application/json", host: "bidpilot.example", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe("aiHandler", () => {
  it("streams text/plain from a server-loaded bid for a signed-in user", async () => {
    const { d, streamFn } = deps();
    const res = await aiHandler("draft", d)(post({ bidId: bid.id, profile }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("## 목차\n- 항목");
    const params = (streamFn.mock.calls[0] as unknown as [Anthropic.Beta.Messages.MessageCreateParams])[0];
    expect(params.model).toBe("claude-sonnet-5-5");
    expect(params).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    expect(JSON.stringify(params.messages)).toContain(bid.title);
  });

  it("never uses notice data sent by the client", async () => {
    const { d, streamFn } = deps();
    await aiHandler("memo", d)(post({ bidId: bid.id, profile, bid: { ...bid, title: "클라이언트가 바꾼 제목" } }));
    expect(JSON.stringify((streamFn.mock.calls[0] as unknown[])[0])).not.toContain("클라이언트가 바꾼 제목");
  });

  it("answers 503 without an API key and 401 without a signed-in user", async () => {
    expect((await aiHandler("draft", deps({ configured: () => false }).d)(post({ bidId: bid.id, profile }))).status).toBe(503);
    const anon = await aiHandler("draft", deps({ userId: async () => null }).d)(post({ bidId: bid.id, profile }));
    expect(anon.status).toBe(401);
    expect(await errorOf(anon)).toBe(COPY.login);
    const broken = await aiHandler("draft", deps({ userId: async () => Promise.reject(new Error("auth down")) }).d)(post({ bidId: bid.id, profile }));
    expect(broken.status).toBe(401);
  });

  it("rejects cross-site requests", async () => {
    const res = await aiHandler("draft", deps().d)(post({ bidId: bid.id, profile }, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    const same = await aiHandler("draft", deps().d)(post({ bidId: bid.id, profile }, { origin: "https://bidpilot.example" }));
    expect(same.status).toBe(200);
  });

  it("validates the body", async () => {
    const h = aiHandler("draft", deps().d);
    expect((await h(post("not json"))).status).toBe(400);
    expect((await h(post({ bidId: "../../etc", profile }))).status).toBe(400);
    const badProfile = await h(post({ bidId: bid.id, profile: { ...profile, companyName: "가".repeat(500) } }));
    expect(badProfile.status).toBe(400);
    expect(await errorOf(badProfile)).toContain("회사 이름");
    expect((await h(post("x".repeat(MAX_BODY_BYTES + 10)))).status).toBe(413);
  });

  it("answers 404 for an unknown notice and 429 when today's limit is used up", async () => {
    expect((await aiHandler("draft", deps().d)(post({ bidId: "nope", profile }))).status).toBe(404);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await aiHandler("draft", deps({ loadBid: async () => Promise.reject(new Error("db down")) }).d)(post({ bidId: bid.id, profile }))).status).toBe(503);
    quiet.mockRestore();
    const consume = vi.fn(async () => ({ ok: false as const, reason: "limit" as const, limit: 20 }));
    const limited = await aiHandler("draft", deps({ consume }).d)(post({ bidId: bid.id, profile }));
    expect(limited.status).toBe(429);
    expect(await errorOf(limited)).toContain("20회");
    const down = await aiHandler("draft", deps({ consume: async () => ({ ok: false, reason: "unavailable", limit: 20 }) }).d)(post({ bidId: bid.id, profile }));
    expect(down.status).toBe(503);
  });

  it("does not count a call for a request that fails validation", async () => {
    const consume = vi.fn(async () => ({ ok: true as const, used: 1, limit: 20 }));
    await aiHandler("draft", deps({ consume }).d)(post({ bidId: "nope", profile }));
    await aiHandler("draft", deps({ consume, userId: async () => null }).d)(post({ bidId: bid.id, profile }));
    expect(consume).not.toHaveBeenCalled();
  });

  it("maps failures before the first word to a status, and appends a note after", async () => {
    const rate = fakeStream([], "end_turn", new Anthropic.RateLimitError(429, undefined, "rate", new Headers()));
    expect((await aiHandler("draft", deps({ stream: rate }).d)(post({ bidId: bid.id, profile }))).status).toBe(429);

    const refusedEarly = fakeStream([thinking], "refusal");
    const r1 = await aiHandler("draft", deps({ stream: refusedEarly }).d)(post({ bidId: bid.id, profile }));
    expect(r1.status).toBe(422);
    expect(await errorOf(r1)).toBe(COPY.refused);

    const refusedLate = fakeStream([delta("검토 의견 앞부분")], "refusal");
    const r2 = await aiHandler("memo", deps({ stream: refusedLate }).d)(post({ bidId: bid.id, profile }));
    expect(r2.status).toBe(200);
    expect(await r2.text()).toMatch(/^검토 의견 앞부분\n\n\(Claude가 답변을 끝까지 쓰지 못했어요/);

    const dropped = fakeStream([delta("앞")], "end_turn", new Anthropic.APIConnectionError({ message: "reset" }));
    const r3 = await aiHandler("memo", deps({ stream: dropped }).d)(post({ bidId: bid.id, profile }));
    expect(await r3.text()).toContain("연결이 끊겨");
  });

  it("uses BIDPILOT_WRITE_MODEL when set", () => {
    expect(writeModel({})).toBe("claude-sonnet-5-5");
    expect(writeModel({ BIDPILOT_WRITE_MODEL: "claude-opus-5-5" })).toBe("claude-opus-5-5");
  });
});
