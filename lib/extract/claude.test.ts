import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_EXTRACT_MODEL, describeApiError, extractModel, extractWithClaude, type MessagesClient } from "./claude";
import { SYSTEM_PROMPT } from "./prompt";

function message(overrides: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: DEFAULT_EXTRACT_MODEL,
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
    ...overrides,
  } as Anthropic.Message;
}

const fake = (impl: () => Promise<Anthropic.Message>) => {
  const create = vi.fn(impl);
  return { client: { messages: { create } } as unknown as MessagesClient, create };
};

const answer = { eligibilityFound: true, requirements: [], summary: "요약", scope: [], keywords: [] };

describe("extractWithClaude", () => {
  it("sends the cached system prompt and the JSON schema, and parses the text block", async () => {
    const { client, create } = fake(async () =>
      message({ content: [{ type: "thinking", thinking: "", signature: "s" } as unknown as Anthropic.ContentBlock, { type: "text", text: JSON.stringify(answer), citations: null }] }),
    );
    const r = await extractWithClaude("문서", { client });
    expect(r).toMatchObject({ ok: true, value: answer, usage: { input: 1200, output: 300, cacheRead: 900, cacheWrite: 0 } });
    const params = create.mock.calls[0] as unknown as [Anthropic.MessageCreateParamsNonStreaming];
    const body = params[0];
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.system).toEqual([{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }]);
    expect(body.output_config?.format?.type).toBe("json_schema");
    expect(body.messages).toEqual([{ role: "user", content: "문서" }]);
    expect(JSON.stringify(body)).not.toMatch(/temperature|budget_tokens|fallbacks/);
  });

  it("uses BIDPILOT_EXTRACT_MODEL when set", () => {
    expect(extractModel({ BIDPILOT_EXTRACT_MODEL: " claude-sonnet-5-5 " })).toBe("claude-sonnet-5-5");
    expect(extractModel({})).toBe("claude-haiku-5-5");
  });

  it("reports refusals, length stops, empty and non-JSON answers", async () => {
    const refusal = fake(async () => message({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } } as Partial<Anthropic.Message>));
    expect(await extractWithClaude("x", { client: refusal.client })).toMatchObject({ ok: false, stopReason: "refusal", error: expect.stringContaining("cyber") });

    const cut = fake(async () => message({ stop_reason: "max_tokens", content: [{ type: "text", text: '{"requirements": [', citations: null }] }));
    expect(await extractWithClaude("x", { client: cut.client })).toMatchObject({ ok: false, stopReason: "max_tokens" });

    const empty = fake(async () => message({ content: [] }));
    expect(await extractWithClaude("x", { client: empty.client })).toMatchObject({ ok: false, error: "Claude가 빈 결과를 반환함" });

    const prose = fake(async () => message({ content: [{ type: "text", text: "죄송하지만", citations: null }] }));
    expect(await extractWithClaude("x", { client: prose.client })).toMatchObject({ ok: false, error: "Claude 결과가 올바른 JSON이 아님" });
  });

  it("turns API errors into a short reason and tells the job when to stop", async () => {
    const headers = new Headers();
    const auth = fake(async () => {
      throw new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", headers);
    });
    const r = await extractWithClaude("x", { client: auth.client });
    expect(r).toMatchObject({ ok: false, stopRun: true, fatal: true });
    if (!r.ok) expect(r.error).not.toContain("x-api-key");

    expect(describeApiError(new Anthropic.RateLimitError(429, undefined, "rate", headers))).toMatchObject({ stopRun: true, transient: true });
    expect(describeApiError(new Anthropic.InternalServerError(529, undefined, "overloaded", headers))).toMatchObject({ stopRun: true, transient: true });
    expect(describeApiError(new Anthropic.InternalServerError(503, undefined, "unavailable", headers))).toMatchObject({ stopRun: true, transient: true });
    // One notice's timeout or 500 does not stop the run (the job stops after a few in a row).
    expect(describeApiError(new Anthropic.APIConnectionTimeoutError())).toMatchObject({ stopRun: false, transient: true, error: "Claude API 응답 시간 초과" });
    expect(describeApiError(new Anthropic.InternalServerError(500, undefined, "boom", headers))).toMatchObject({ stopRun: false, transient: true });
    expect(describeApiError(new Anthropic.APIConnectionError({ message: "down" }))).toMatchObject({ stopRun: true, transient: true });
    expect(describeApiError(new Anthropic.PaymentRequiredError(402, undefined, "billing", headers))).toMatchObject({ stopRun: true, fatal: true });
    expect(describeApiError(new Anthropic.BadRequestError(400, undefined, "bad", headers))).toMatchObject({ stopRun: false });
    expect(describeApiError(new Anthropic.BadRequestError(400, undefined, "bad", headers)).transient).toBeUndefined();
    // The job's own deadline: stop, and do not record it against the notice.
    expect(describeApiError(new Anthropic.APIUserAbortError())).toMatchObject({ stopRun: true });
    expect(describeApiError(new Anthropic.APIUserAbortError()).transient).toBeUndefined();
    expect(describeApiError(new Error("boom"))).toMatchObject({ stopRun: false });
  });
});
