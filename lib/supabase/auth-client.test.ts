import { afterEach, describe, expect, it, vi } from "vitest";

const createServerClient = vi.fn((url: string, key: string, options: unknown) => ({ url, key, options }));
const createClient = vi.fn(async () => ({ fallback: true }));
vi.mock("@supabase/ssr", () => ({ createServerClient: (u: string, k: string, o: unknown) => createServerClient(u, k, o) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("./server", () => ({ createClient: () => createClient() }));

const { createAuthClient, visitorIp } = await import("./auth-client");

afterEach(() => {
  vi.unstubAllEnvs();
  createServerClient.mockClear();
  createClient.mockClear();
});

describe("visitorIp", () => {
  it("reads x-real-ip, else the first x-forwarded-for entry", () => {
    expect(visitorIp(new Headers({ "x-real-ip": "203.0.113.5" }))).toBe("203.0.113.5");
    expect(visitorIp(new Headers({ "x-forwarded-for": "2001:db8::1, 10.0.0.1" }))).toBe("2001:db8::1");
  });

  it("refuses anything that is not an IP", () => {
    expect(visitorIp(new Headers({ "x-real-ip": "1.2.3.4; x-evil=1" }))).toBeNull();
    expect(visitorIp(new Headers({ "x-forwarded-for": "evil.example" }))).toBeNull();
    expect(visitorIp(new Headers())).toBeNull();
  });
});

describe("createAuthClient", () => {
  it("forwards the visitor IP with the secret key", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_test");
    await createAuthClient("203.0.113.5");
    expect(createServerClient).toHaveBeenCalledTimes(1);
    const [url, key, options] = createServerClient.mock.calls[0]!;
    expect(url).toBe("https://x.supabase.co");
    expect(key).toBe("sb_secret_test");
    expect(options).toMatchObject({ global: { headers: { "Sb-Forwarded-For": "203.0.113.5" } } });
  });

  it("falls back to the publishable-key client without the secret key or an IP", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    expect(await createAuthClient("203.0.113.5")).toEqual({ fallback: true });
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_test");
    expect(await createAuthClient(null)).toEqual({ fallback: true });
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("does not use a legacy service_role key for forwarding", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("SUPABASE_SECRET_KEY", "eyJhbGciOiJIUzI1NiJ9.legacy.jwt");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await createAuthClient("203.0.113.5")).toEqual({ fallback: true });
    expect(createServerClient).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("eyJ");
    warn.mockRestore();
  });

  it("is null when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await createAuthClient("203.0.113.5")).toBeNull();
  });
});
