import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeAiCall, dailyLimit, globalDailyLimit, isNewAccount, newAccountDailyLimit, type ConsumeFn } from "./usage";

/** An account created long before any date used below. */
const OLD = { createdAt: "2025-01-01T00:00:00Z" };
const user = (id: string) => ({ id, ...OLD });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("consumeAiCall", () => {
  it("counts per Asia/Seoul day under the per-user limit and the service-wide cap", async () => {
    const consume = vi.fn<ConsumeFn>(async () => ({ data: 3, error: null }));
    // 2026-11-30 23:30 UTC is already 12-01 in Korea.
    const r = await consumeAiCall(user("user-1"), new Date("2026-11-30T23:30:00Z"), consume);
    expect(r).toEqual({ ok: true, used: 3, limit: 20 });
    expect(consume).toHaveBeenCalledWith({ p_user: "user-1", p_day: "2026-12-01", p_limit: 20, p_global_limit: 200 });
  });

  it("passes BIDPILOT_AI_GLOBAL_DAILY_LIMIT and reports the service-wide cap separately", async () => {
    vi.stubEnv("BIDPILOT_AI_GLOBAL_DAILY_LIMIT", "50");
    const consume = vi.fn<ConsumeFn>(async () => ({ data: -1, error: null }));
    expect(await consumeAiCall(user("u"), new Date(), consume)).toEqual({ ok: false, reason: "global", limit: 50 });
    expect(consume.mock.calls[0]![0].p_global_limit).toBe(50);
  });

  it("reports the user's limit when the function returns null, and fails closed on errors", async () => {
    expect(await consumeAiCall(user("u"), new Date(), async () => ({ data: null, error: null }))).toMatchObject({ ok: false, reason: "limit" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await consumeAiCall(user("u"), new Date(), async () => ({ data: null, error: { code: "42501", message: "permission denied for function consume_ai_call" } }))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall(user("u"), new Date(), async () => Promise.reject(new Error("network")))).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await consumeAiCall(user("u"), new Date(), null)).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("retries once with the 0003 signature while 0004 is not applied, and logs that once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mismatch = { code: "PGRST202", message: "Could not find the function public.consume_ai_call(p_day, p_global_limit, p_limit, p_user) in the schema cache" };
    const consume = vi.fn<ConsumeFn>(async (args) => (args.p_global_limit === undefined ? { data: 4, error: null } : { data: null, error: mismatch }));
    expect(await consumeAiCall(user("u"), new Date("2026-11-30T03:00:00Z"), consume)).toEqual({ ok: true, used: 4, limit: 20 });
    expect(consume).toHaveBeenCalledTimes(2);
    expect(consume.mock.calls[1]![0]).toEqual({ p_user: "u", p_day: "2026-11-30", p_limit: 20 });
    await consumeAiCall(user("u"), new Date(), consume);
    expect(warn).toHaveBeenCalledTimes(1);

    // The old function can still say the user's limit is used up; nothing fails open.
    const limited = vi.fn<ConsumeFn>(async (args) => (args.p_global_limit === undefined ? { data: null, error: null } : { data: null, error: mismatch }));
    expect(await consumeAiCall(user("u"), new Date(), limited)).toMatchObject({ ok: false, reason: "limit" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = vi.fn<ConsumeFn>(async () => ({ data: null, error: mismatch }));
    expect(await consumeAiCall(user("u"), new Date(), broken)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(broken).toHaveBeenCalledTimes(2);
  });
});

describe("new accounts", () => {
  const NOW = new Date("2026-11-30T03:00:00Z");
  const DAY = 86_400_000;
  const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

  it("gives an account younger than 7 days the smaller limit and says so when it is used up", async () => {
    const consume = vi.fn<ConsumeFn>(async () => ({ data: 2, error: null }));
    expect(await consumeAiCall({ id: "new", createdAt: ago(6.9) }, NOW, consume)).toEqual({ ok: true, used: 2, limit: 5 });
    expect(consume.mock.calls[0]![0]).toMatchObject({ p_user: "new", p_limit: 5, p_global_limit: 200 });
    const used = await consumeAiCall({ id: "new", createdAt: ago(1) }, NOW, async () => ({ data: null, error: null }));
    expect(used).toEqual({ ok: false, reason: "limit", limit: 5, newAccount: true });
  });

  it("gives the regular limit from the 7th day on", async () => {
    const consume = vi.fn<ConsumeFn>(async () => ({ data: 6, error: null }));
    expect(await consumeAiCall({ id: "old", createdAt: ago(7) }, NOW, consume)).toEqual({ ok: true, used: 6, limit: 20 });
    expect(consume.mock.calls[0]![0].p_limit).toBe(20);
    expect(await consumeAiCall({ id: "old", createdAt: ago(30) }, NOW, async () => ({ data: null, error: null }))).toEqual({
      ok: false,
      reason: "limit",
      limit: 20,
    });
  });

  it("treats a missing or unreadable creation time as a new account", () => {
    expect(isNewAccount(undefined, NOW)).toBe(true);
    expect(isNewAccount(null, NOW)).toBe(true);
    expect(isNewAccount("not a date", NOW)).toBe(true);
    expect(isNewAccount(ago(8), NOW)).toBe(false);
  });

  it("reads BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT, never above the regular limit", async () => {
    expect(newAccountDailyLimit({})).toBe(5);
    expect(newAccountDailyLimit({ BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT: " 3 " })).toBe(3);
    for (const bad of ["0", "1001", "2.5", "", "few", "-1"]) expect(newAccountDailyLimit({ BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT: bad })).toBe(5);
    expect(newAccountDailyLimit({ BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT: "50" })).toBe(20);
    expect(newAccountDailyLimit({ BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT: "8", BIDPILOT_AI_DAILY_LIMIT: "4" })).toBe(4);

    // When the regular limit is the smaller one, a new account is not told otherwise.
    vi.stubEnv("BIDPILOT_AI_DAILY_LIMIT", "3");
    const consume = vi.fn<ConsumeFn>(async () => ({ data: null, error: null }));
    expect(await consumeAiCall({ id: "new", createdAt: ago(1) }, NOW, consume)).toEqual({ ok: false, reason: "limit", limit: 3 });
    vi.stubEnv("BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT", "2");
    expect(await consumeAiCall({ id: "new", createdAt: ago(1) }, NOW, consume)).toEqual({ ok: false, reason: "limit", limit: 2, newAccount: true });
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
