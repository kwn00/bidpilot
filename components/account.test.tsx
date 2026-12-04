import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { demoProfile } from "@/lib/demo";
import { AppInfoProvider, ToastProvider } from "./app-context";
import { WorkspaceProvider } from "./workspace";

// In-app /login links carry the page they are on (?next=), so signing in
// returns there instead of always landing on 오늘 공고.

const nav = vi.hoisted(() => ({
  pathname: null as string | null,
  search: null as URLSearchParams | null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.search,
}));

const { LoginLink, SignInHint } = await import("./account");

const profile = demoProfile(new Date("2026-12-01T01:00:00Z"));

function wrap(node: ReactNode, { signedIn = false, authAvailable = true } = {}) {
  return (
    <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable, aiConfigured: false, email: signedIn ? "a@example.com" : null }}>
      <ToastProvider>
        <WorkspaceProvider init={{ profile, customized: false, watchlist: [] }} demoProfile={profile} signedIn={signedIn} mode="live" liveAvailable>
          {node}
        </WorkspaceProvider>
      </ToastProvider>
    </AppInfoProvider>
  );
}

const at = (pathname: string | null, search = "") => {
  nav.pathname = pathname;
  nav.search = pathname === null ? null : new URLSearchParams(search);
};

afterEach(() => at(null));

describe("LoginLink", () => {
  it("returns to the current notice after signing in", () => {
    at("/bids/R26BK01234567-000");
    expect(renderToString(<LoginLink className="link">로그인</LoginLink>)).toBe(
      '<a class="link" href="/login?next=%2Fbids%2FR26BK01234567-000">로그인</a>',
    );
  });

  it("keeps the query of the current page", () => {
    at("/watchlist", "tab=all&sort=close");
    expect(renderToString(<LoginLink>로그인</LoginLink>)).toContain('href="/login?next=%2Fwatchlist%3Ftab%3Dall%26sort%3Dclose"');
  });

  it("is plain /login on the home page, on the login page and outside the router", () => {
    at("/");
    expect(renderToString(<LoginLink>로그인</LoginLink>)).toContain('href="/login"');
    at("/login", "next=%2Fwatchlist");
    expect(renderToString(<LoginLink>로그인</LoginLink>)).toContain('href="/login"');
    at(null);
    expect(renderToString(<LoginLink>로그인</LoginLink>)).toContain('href="/login"');
  });
});

describe("SignInHint", () => {
  it("links visitors to /login with the current page as ?next=", () => {
    at("/company");
    const html = renderToString(wrap(<SignInHint />));
    expect(html).toContain("로그인하면 프로필과 관심 공고를 계정에 저장할 수 있어요");
    expect(html).toContain('href="/login?next=%2Fcompany"');
  });

  it("offers saving from now on, not a move of what this browser already saved", () => {
    // Signing in does not move browser data (app/login/page.tsx), so the hint
    // must not read as "sign in and what you saved here gets saved".
    at("/watchlist");
    const html = renderToString(wrap(<SignInHint />));
    expect(html).not.toContain("관심 공고가 저장돼요");
    expect(html).not.toContain("옮겨");
  });

  it("is hidden when signed in or when sign-in is not set up", () => {
    at("/company");
    expect(renderToString(wrap(<SignInHint />, { signedIn: true }))).not.toContain("/login");
    expect(renderToString(wrap(<SignInHint />, { authAvailable: false }))).not.toContain("/login");
  });
});
