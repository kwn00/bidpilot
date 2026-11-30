import { describe, expect, it, vi } from "vitest";
import { consumeAiCall, dailyLimit, type ConsumeFn } from "./usage";

describe("consumeAiCall", () => {
  it("counts per Asia/Seoul day", async () => {
    const consume = vi.fn<ConsumeFn>(async () => ({ data: 3, error: null }));
    // 2026-11-30 23:30 UTC is already 12-01 in Korea.
    const r = await consumeAiCall("user-1", new Date("2026-11-30T23:30:00Z"), consume);
    expect(r).toEqual({ ok: true, used: 3, limit: 20 });
    expect(consume).toHaveBeenCalledWith({ p_user: "user-1", p_day: "2026-12-01", p_limit: 20 });
  });

  it("reports the limit when the function returns null, and fails closed on errors", async () => {
    expect(await consumeAiCall("u", new Date(), async () => ({ data: null, error: null }))).toMatchObject({ ok: false, reason: "limit" });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await consumeAiCall("u", new Date(), async () => ({ data: null, error: { message: "function consume_ai_call does not exist" } }))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall("u", new Date(), async () => Promise.reject(new Error("network")))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall("u", new Date(), null)).toMatchObject({ ok: false, reason: "unavailable" });
    quiet.mockRestore();
  });

  it("reads BIDPILOT_AI_DAILY_LIMIT within bounds", () => {
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "5" })).toBe(5);
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "0" })).toBe(20);
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "abc" })).toBe(20);
    expect(dailyLimit({})).toBe(20);
  });
});
