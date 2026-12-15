import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

afterEach(() => vi.unstubAllEnvs());

/** The request headers Next.js renders with, as NextResponse.next forwards them. */
function forwardedRequestHeader(res: Response, name: string): string | null {
  return res.headers.get(`x-middleware-request-${name}`);
}

describe("proxy", () => {
  it("sends a nonce policy to the browser and the same policy to the render", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const res = await proxy(new NextRequest("https://bidpilot.test/"));
    const csp = res.headers.get("content-security-policy");
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
    expect(forwardedRequestHeader(res, "content-security-policy")).toBe(csp);
  });

  it("uses a new nonce on every request", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const nonce = async () =>
      (await proxy(new NextRequest("https://bidpilot.test/"))).headers.get("content-security-policy")!.match(/'nonce-([^']+)'/)![1];
    expect(await nonce()).not.toBe(await nonce());
  });

  it("keeps the visitor's cookies on the request it forwards", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    // No sb- cookie: no Supabase call, but the request must still be forwarded whole.
    const req = new NextRequest("https://bidpilot.test/company", { headers: { cookie: "theme=dark" } });
    const res = await proxy(req);
    expect(forwardedRequestHeader(res, "cookie")).toBe("theme=dark");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});
