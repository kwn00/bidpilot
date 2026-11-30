import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeAiCall, dailyLimit, globalDailyLimit, type ConsumeFn } from "./usage";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("consumeAiCall", () => {
  it("counts per Asia/Seoul day under the per-user limit and the service-wide cap", async () => {
    const consume = vi.fn<ConsumeFn>(async () => ({ data: 3, error: null }));
    // 2026-11-30 23:30 UTC is already 12-01 in Korea.
    const r = await consumeAiCall("user-1", new Date("2026-11-30T23:30:00Z"), consume);
    expect(r).toEqual({ ok: true, used: 3, limit: 20 });
    expect(consume).toHaveBeenCalledWith({ p_user: "user-1", p_day: "2026-12-01", p_limit: 20, p_global_limit: 200 });
  });

  it("passes BIDPILOT_AI_GLOBAL_DAILY_LIMIT and reports the service-wide cap separately", async () => {
    vi.stubEnv("BIDPILOT_AI_GLOBAL_DAILY_LIMIT", "50");
    const consume = vi.fn<ConsumeFn>(async () => ({ data: -1, error: null }));
    expect(await consumeAiCall("u", new Date(), consume)).toEqual({ ok: false, reason: "global", limit: 50 });
    expect(consume.mock.calls[0]![0].p_global_limit).toBe(50);
  });

  it("reports the user's limit when the function returns null, and fails closed on errors", async () => {
    expect(await consumeAiCall("u", new Date(), async () => ({ data: null, error: null }))).toMatchObject({ ok: false, reason: "limit" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await consumeAiCall("u", new Date(), async () => ({ data: null, error: { code: "42501", message: "permission denied for function consume_ai_call" } }))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall("u", new Date(), async () => Promise.reject(new Error("network")))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall("u", new Date(), null)).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("retries once with the 0003 signature while 0004 is not applied, and logs that once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mismatch = { code: "PGRST202", message: "Could not find the function public.consume_ai_call(p_day, p_global_limit, p_limit, p_user) in the schema cache" };
    const consume = vi.fn<ConsumeFn>(async (args) => (args.p_global_limit === undefined ? { data: 4, error: null } : { data: null, error: mismatch }));
    expect(await consumeAiCall("u", new Date("2026-11-30T03:00:00Z"), consume)).toEqual({ ok: true, used: 4, limit: 20 });
    expect(consume).toHaveBeenCalledTimes(2);
    expect(consume.mock.calls[1]![0]).toEqual({ p_user: "u", p_day: "2026-11-30", p_limit: 20 });
    await consumeAiCall("u", new Date(), consume);
    expect(warn).toHaveBeenCalledTimes(1);

    // The old function can still say the user's limit is used up; nothing fails open.
    const limited = vi.fn<ConsumeFn>(async (args) => (args.p_global_limit === undefined ? { data: null, error: null } : { data: null, error: mismatch }));
    expect(await consumeAiCall("u", new Date(), limited)).toMatchObject({ ok: false, reason: "limit" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = vi.fn<ConsumeFn>(async () => ({ data: null, error: mismatch }));
    expect(await consumeAiCall("u", new Date(), broken)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(broken).toHaveBeenCalledTimes(2);
  });
});

describe("limits from the environment", () => {
  it("reads BIDPILOT_AI_DAILY_LIMIT within bounds", () => {
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "5" })).toBe(5);
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "0" })).toBe(20);
    expect(dailyLimit({ BIDPILOT_AI_DAILY_LIMIT: "abc" })).toBe(20);
    expect(dailyLimit({})).toBe(20);
  });

  it("reads BIDPILOT_AI_GLOBAL_DAILY_LIMIT as an integer from 1 to 100000, default 200", () => {
    expect(globalDailyLimit({ BIDPILOT_AI_GLOBAL_DAILY_LIMIT: "1000" })).toBe(1000);
    expect(globalDailyLimit({ BIDPILOT_AI_GLOBAL_DAILY_LIMIT: " 100000 " })).toBe(100_000);
    for (const bad of ["0", "100001", "2.5", "", "lots", "-3"]) {
      expect(globalDailyLimit({ BIDPILOT_AI_GLOBAL_DAILY_LIMIT: bad })).toBe(200);
    }
    expect(globalDailyLimit({})).toBe(200);
  });
});
