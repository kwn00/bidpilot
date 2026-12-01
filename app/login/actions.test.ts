import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signupsOpen } from "./signups";

const signInWithOtp = vi.fn();
const verifyOtp = vi.fn();
const redirect = vi.fn((path: string) => {
  throw Object.assign(new Error("NEXT_REDIRECT"), { path });
});
const createAuthClient = vi.fn(async (_ip: string | null) => ({ auth: { signInWithOtp, verifyOtp } }));
vi.mock("@/lib/supabase/auth-client", () => ({
  createAuthClient: (ip: string | null) => createAuthClient(ip),
  visitorIp: (h: Headers) => h.get("x-real-ip"),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: "https://bidpilot.example", "x-real-ip": "203.0.113.5" }) }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => redirect(path) }));

const { requestMagicLink, verifyLoginCode } = await import("./actions");

const form = (email: string) => {
  const f = new FormData();
  f.set("email", email);
  f.set("next", "/watchlist");
  return f;
};

/** What supabase-js returns for `shouldCreateUser: false` and an address without an account. */
const noAccount = { __isAuthError: true, name: "AuthApiError", status: 422, code: "otp_disabled", message: "Signups not allowed for otp" };
const apiError = (status: number, code: string, message = code) => ({ __isAuthError: true, name: "AuthApiError", status, code, message });
const unreachable = { __isAuthError: true, name: "AuthRetryableFetchError", status: 0, message: "fetch failed" };

/** Runs the action in closed mode under fake timers; resolves with the answer and how long it took. */
async function closedRequest(email: string): Promise<{ state: Awaited<ReturnType<typeof requestMagicLink>>; ms: number }> {
  const started = Date.now();
  let state: Awaited<ReturnType<typeof requestMagicLink>> | undefined;
  const p = requestMagicLink({ status: "idle", email: "" }, form(email)).then((s) => (state = s));
  await vi.advanceTimersByTimeAsync(1_999);
  if (state) return { state, ms: Date.now() - started };
  await vi.advanceTimersByTimeAsync(1);
  await p;
  return { state: state!, ms: Date.now() - started };
}

beforeEach(() => {
  signInWithOtp.mockReset();
  verifyOtp.mockReset();
  redirect.mockClear();
  createAuthClient.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("requestMagicLink", () => {
  it("creates accounts while sign-ups are open (the default)", async () => {
    signInWithOtp.mockResolvedValue({ error: null });
    expect(await requestMagicLink({ status: "idle", email: "" }, form("a@example.com"))).toEqual({ status: "sent", email: "a@example.com" });
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: "a@example.com",
      options: { emailRedirectTo: "https://bidpilot.example/auth/callback?next=%2Fwatchlist", shouldCreateUser: true },
    });
  });

  it("never creates an account while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    signInWithOtp.mockResolvedValue({ error: null });
    await closedRequest("member@example.com");
    expect(signInWithOtp.mock.calls[0]![0].options.shouldCreateUser).toBe(false);
  });

  it("answers an unknown address exactly like a known one while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    signInWithOtp.mockResolvedValueOnce({ error: null });
    const known = await closedRequest("member@example.com");
    signInWithOtp.mockResolvedValueOnce({ error: noAccount });
    const unknown = await closedRequest("stranger@example.com");
    expect(known.state).toEqual({ status: "sent", email: "member@example.com" });
    expect(unknown.state).toEqual({ status: "sent", email: "stranger@example.com" });
  });

  it("answers 'sent' for errors only an address with an account can get while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    // Supabase sends a mail (and so applies these) only for an address that has an account.
    const onlyKnown = [
      apiError(429, "over_email_send_rate_limit", "For security purposes, you can only request this after 47 seconds."),
      apiError(400, "email_address_not_authorized", "Email address not authorized"),
      apiError(422, "signup_disabled", "Signups not allowed for this instance"),
      apiError(500, "unexpected_failure", "Error sending magic link email"),
      apiError(429, "", "Too many requests"),
      new Error("something else"),
    ];
    for (const error of onlyKnown) {
      signInWithOtp.mockResolvedValueOnce({ error });
      expect((await closedRequest("member@example.com")).state).toEqual({ status: "sent", email: "member@example.com" });
    }
    signInWithOtp.mockRejectedValueOnce(new Error("thrown"));
    expect((await closedRequest("member@example.com")).state).toEqual({ status: "sent", email: "member@example.com" });
    // Only the code is logged, never the address or Auth's message.
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain("over_email_send_rate_limit");
    expect(logged).not.toMatch(/member@example\.com|47 seconds|magic link email/);
  });

  it("still reports errors that hit every address alike while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    signInWithOtp.mockResolvedValueOnce({ error: unreachable });
    expect((await closedRequest("member@example.com")).state).toMatchObject({ status: "error", error: expect.stringContaining("연결하지 못했어요") });
    signInWithOtp.mockResolvedValueOnce({ error: apiError(429, "over_request_rate_limit", "Request rate limit reached") });
    expect((await closedRequest("member@example.com")).state).toMatchObject({ status: "error", error: expect.stringContaining("보낼 수 없어요") });
  });

  it("takes the same minimum time for every answer while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    for (const answer of [{ error: null }, { error: noAccount }, { error: apiError(429, "over_email_send_rate_limit") }, { error: unreachable }]) {
      signInWithOtp.mockResolvedValueOnce(answer);
      expect((await closedRequest("member@example.com")).ms).toBe(2_000);
    }
    // A slow Auth answer (a mail being sent) is not padded further.
    signInWithOtp.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ error: null }), 2_500)));
    const started = Date.now();
    const p = requestMagicLink({ status: "idle", email: "" }, form("member@example.com"));
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await p).toEqual({ status: "sent", email: "member@example.com" });
    expect(Date.now() - started).toBe(2_500);
  });

  it("reports errors at once while sign-ups are open", async () => {
    vi.useFakeTimers();
    signInWithOtp.mockResolvedValue({ error: apiError(429, "over_email_send_rate_limit", "rate") });
    const r = await requestMagicLink({ status: "idle", email: "" }, form("member@example.com"));
    expect(r).toMatchObject({ status: "error", error: expect.stringContaining("보낼 수 없어요") });
  });

  it("answers a malformed address at once, in either mode", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    vi.useFakeTimers();
    expect(await requestMagicLink({ status: "idle", email: "" }, form("not an address"))).toMatchObject({ status: "error" });
    expect(signInWithOtp).not.toHaveBeenCalled();
  });
});

describe("signupsOpen", () => {
  it("is open by default and closed only on request, or on a value it does not know", () => {
    expect(signupsOpen({})).toBe(true);
    expect(signupsOpen({ BIDPILOT_SIGNUPS: "open" })).toBe(true);
    expect(signupsOpen({ BIDPILOT_SIGNUPS: " Closed " })).toBe(false);
    expect(signupsOpen({ BIDPILOT_SIGNUPS: "no" })).toBe(false);
  });
});

describe("verifyLoginCode", () => {
  const codeForm = (code: string, email = "a@example.com", next = "/watchlist") => {
    const f = new FormData();
    f.set("email", email);
    f.set("code", code);
    f.set("next", next);
    return f;
  };
  const idle = { status: "idle" as const };

  it("signs in with the code and goes to ?next", async () => {
    verifyOtp.mockResolvedValue({ error: null });
    await expect(verifyLoginCode(idle, codeForm(" 123 456 "))).rejects.toMatchObject({ path: "/watchlist" });
    expect(verifyOtp).toHaveBeenCalledWith({ email: "a@example.com", token: "123456", type: "email" });
  });

  it("never redirects off-site", async () => {
    verifyOtp.mockResolvedValue({ error: null });
    await expect(verifyLoginCode(idle, codeForm("123456", "a@example.com", "https://evil.example/x"))).rejects.toMatchObject({ path: "/" });
  });

  it("checks the code's shape before calling Supabase", async () => {
    for (const bad of ["", "12345", "12a456", "12345678901"]) {
      expect(await verifyLoginCode(idle, codeForm(bad))).toMatchObject({ status: "error", error: expect.stringContaining("6자리") });
    }
    expect(await verifyLoginCode(idle, codeForm("123456", "not-an-email"))).toMatchObject({ status: "error" });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("gives one answer for a wrong, used or expired code and an unknown address", async () => {
    const answers = new Set<string>();
    for (const err of [apiError(403, "otp_expired", "Token has expired or is invalid"), apiError(401, "invalid_credentials"), noAccount]) {
      verifyOtp.mockResolvedValueOnce({ error: err });
      const s = await verifyLoginCode(idle, codeForm("123456"));
      expect(s.status).toBe("error");
      answers.add(s.error!);
    }
    expect(answers.size).toBe(1);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("does not blame the visitor when a rate limit is hit, and says when Auth is unreachable", async () => {
    verifyOtp.mockResolvedValueOnce({ error: apiError(429, "over_request_rate_limit") });
    expect((await verifyLoginCode(idle, codeForm("123456"))).error).toContain("요청이 많아");
    verifyOtp.mockResolvedValueOnce({ error: unreachable });
    expect((await verifyLoginCode(idle, codeForm("123456"))).error).toContain("연결하지 못했어요");
  });

  it("logs only the error code, never the address or the digits", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    verifyOtp.mockResolvedValueOnce({ error: apiError(403, "otp_expired") });
    await verifyLoginCode(idle, codeForm("654321", "secret@example.com"));
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("otp_expired");
    expect(logged).not.toContain("654321");
    expect(logged).not.toContain("secret@example.com");
  });
});

describe("sign-in code details", () => {
  const idle = { status: "idle" as const };
  const codeForm = (code: string) => {
    const f = new FormData();
    f.set("email", "a@example.com");
    f.set("code", code);
    f.set("next", "/");
    return f;
  };

  it("asks Supabase through the visitor-IP client", async () => {
    verifyOtp.mockResolvedValue({ error: null });
    await expect(verifyLoginCode(idle, codeForm("123456"))).rejects.toMatchObject({ path: "/" });
    expect(createAuthClient).toHaveBeenCalledWith("203.0.113.5");
  });

  it("accepts full-width digits and dash or invisible separators", async () => {
    verifyOtp.mockResolvedValue({ error: null });
    for (const typed of ["１２３４５６", "123\u2013456", "123\u200b456", "123 456", "123-456"]) {
      verifyOtp.mockClear();
      await expect(verifyLoginCode(idle, codeForm(typed))).rejects.toMatchObject({ path: "/" });
      expect(verifyOtp).toHaveBeenCalledWith({ email: "a@example.com", token: "123456", type: "email" });
    }
  });

  it("echoes the address and the typed digits on a failed try", async () => {
    verifyOtp.mockResolvedValueOnce({ error: apiError(403, "otp_expired") });
    expect(await verifyLoginCode(idle, codeForm("12 34 56"))).toMatchObject({ status: "error", email: "a@example.com", code: "123456" });
    expect(await verifyLoginCode(idle, codeForm("12a"))).toMatchObject({ status: "error", email: "a@example.com", code: "12a" });
  });

  it("stays on the code step when the same address asks again within the resend interval", async () => {
    signInWithOtp.mockResolvedValue({ error: apiError(429, "over_email_send_rate_limit") });
    const sent = { status: "sent" as const, email: "a@example.com" };
    const again = await requestMagicLink(sent, form("a@example.com"));
    expect(again).toMatchObject({ status: "sent", email: "a@example.com", notice: expect.stringContaining("1분") });
    // A first request (nothing sent before) or another address: the error is shown.
    expect((await requestMagicLink({ status: "idle", email: "" }, form("a@example.com"))).status).toBe("error");
    expect((await requestMagicLink(sent, form("b@example.com"))).status).toBe("error");
  });
});

describe("sign-in edge cases from the pre-ship review", () => {
  const idle = { status: "idle" as const };

  it("keeps the code step open with a message when the address is malformed", async () => {
    const f = new FormData();
    f.set("email", "name@company,co.kr");
    f.set("code", "123456");
    f.set("next", "/");
    expect(await verifyLoginCode(idle, f)).toMatchObject({ status: "error", email: "name@company,co.kr", code: "123456", error: expect.stringContaining("이메일") });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("treats a resend for the code step just left (resend_of) like a same-page resend", async () => {
    signInWithOtp.mockResolvedValue({ error: apiError(429, "over_email_send_rate_limit") });
    const f = form("a@example.com");
    f.set("resend_of", "a@example.com");
    expect(await requestMagicLink({ status: "idle", email: "" }, f)).toMatchObject({ status: "sent", notice: expect.stringContaining("1분") });
    const g = form("a@example.com");
    g.set("resend_of", "b@example.com");
    expect((await requestMagicLink({ status: "idle", email: "" }, g)).status).toBe("error");
  });
});
