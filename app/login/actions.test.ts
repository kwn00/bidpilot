import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signupsOpen } from "./signups";

const signInWithOtp = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signInWithOtp } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: "https://bidpilot.example" }) }));

const { requestMagicLink } = await import("./actions");

const form = (email: string) => {
  const f = new FormData();
  f.set("email", email);
  f.set("next", "/watchlist");
  return f;
};

/** What supabase-js returns for `shouldCreateUser: false` and an address without an account. */
const noAccount = { __isAuthError: true, name: "AuthApiError", status: 422, code: "otp_disabled", message: "Signups not allowed for otp" };

beforeEach(() => {
  signInWithOtp.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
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
    signInWithOtp.mockResolvedValue({ error: null });
    await requestMagicLink({ status: "idle", email: "" }, form("member@example.com"));
    expect(signInWithOtp.mock.calls[0]![0].options.shouldCreateUser).toBe(false);
  });

  it("answers an unknown address exactly like a known one while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    signInWithOtp.mockResolvedValueOnce({ error: null });
    const known = await requestMagicLink({ status: "idle", email: "" }, form("member@example.com"));
    signInWithOtp.mockResolvedValueOnce({ error: noAccount });
    const unknown = await requestMagicLink({ status: "idle", email: "" }, form("stranger@example.com"));
    expect(known).toEqual({ status: "sent", email: "member@example.com" });
    expect(unknown).toEqual({ status: "sent", email: "stranger@example.com" });
  });

  it("still reports other errors while sign-ups are closed", async () => {
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    signInWithOtp.mockResolvedValue({ error: { __isAuthError: true, name: "AuthApiError", status: 429, code: "over_email_send_rate_limit", message: "rate" } });
    const r = await requestMagicLink({ status: "idle", email: "" }, form("member@example.com"));
    expect(r).toMatchObject({ status: "error", error: expect.stringContaining("너무 자주") });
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
