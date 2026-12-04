import { describe, expect, it } from "vitest";
import { loginHref, safeNextPath } from "./redirect";

describe("safeNextPath", () => {
  it("keeps same-origin relative paths with query and hash", () => {
    expect(safeNextPath("/")).toBe("/");
    expect(safeNextPath("/bids/R26BK00012345-000")).toBe("/bids/R26BK00012345-000");
    expect(safeNextPath("/watchlist?tab=all#top")).toBe("/watchlist?tab=all#top");
    expect(safeNextPath("  /company  ")).toBe("/company");
  });

  it("normalizes dot segments without leaving the site", () => {
    expect(safeNextPath("/a/../company")).toBe("/company");
    expect(safeNextPath("/../../etc")).toBe("/etc");
    expect(safeNextPath("/a//b")).toBe("/a//b");
  });

  it("falls back for missing or empty values", () => {
    expect(safeNextPath(null)).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
    expect(safeNextPath("")).toBe("/");
    expect(safeNextPath("   ", "/company")).toBe("/company");
  });

  it("rejects anything that could reach another origin", () => {
    for (const bad of [
      "https://evil.example/",
      "http://evil.example",
      "//evil.example/path",
      "///evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "/%5Cevil.example\\x",
      "javascript:alert(1)",
      "evil.example",
      "bids/1",
      "/\tevil",
      "/\nevil",
      "/" + "a".repeat(600),
      "/.//evil.example",
      "/./..//evil.example/path?x=1",
      "/a/..//evil.example",
    ]) {
      expect(safeNextPath(bad), bad).toBe("/");
    }
  });

  it("does not loop back into the sign-in flow", () => {
    expect(safeNextPath("/login")).toBe("/");
    expect(safeNextPath("/login?next=/x")).toBe("/");
    expect(safeNextPath("/auth/callback?code=x")).toBe("/");
    expect(safeNextPath("/auth/signout")).toBe("/");
  });
});

describe("loginHref", () => {
  /** The ?next= value of a link, as the login page reads it. */
  const nextOf = (href: string) => new URL(href, "https://bidpilot.invalid").searchParams.get("next");

  it("carries the current path and query, encoded", () => {
    expect(loginHref("/bids/R26BK00012345-000")).toBe("/login?next=%2Fbids%2FR26BK00012345-000");
    expect(loginHref("/watchlist", "tab=all&sort=close")).toBe("/login?next=%2Fwatchlist%3Ftab%3Dall%26sort%3Dclose");
    expect(loginHref("/watchlist", "?tab=all")).toBe("/login?next=%2Fwatchlist%3Ftab%3Dall");
    expect(nextOf(loginHref("/company", "q=a+b&x=%26"))).toBe("/company?q=a+b&x=%26");
  });

  it("only puts values in ?next= that safeNextPath keeps as they are", () => {
    for (const [path, search] of [
      ["/bids/b01", ""],
      ["/prespecs", "page=2"],
      ["/company", "a=1&next=%2F%2Fevil.example"],
      ["/bids/공고", "q=유지관리"],
      ["/a/../company", ""],
    ] as const) {
      const next = nextOf(loginHref(path, search));
      expect(next, `${path}?${search}`).not.toBeNull();
      expect(safeNextPath(next)).toBe(next);
    }
  });

  it("is plain /login on the home page, the sign-in pages and without a path", () => {
    expect(loginHref("/")).toBe("/login");
    expect(loginHref("/", "")).toBe("/login");
    expect(loginHref("/", "?")).toBe("/login");
    expect(loginHref("/login")).toBe("/login");
    expect(loginHref("/login", "next=%2Fwatchlist")).toBe("/login");
    expect(loginHref("/login/")).toBe("/login");
    expect(loginHref("/auth/callback", "code=x")).toBe("/login");
    expect(loginHref("/auth")).toBe("/login");
    expect(loginHref(null)).toBe("/login");
    expect(loginHref(undefined, "a=1")).toBe("/login");
  });

  it("keeps the home page's query", () => {
    expect(loginHref("/", "a=1")).toBe("/login?next=%2F%3Fa%3D1");
  });

  it("drops a query too long to pass, keeping the path", () => {
    expect(loginHref("/watchlist", `q=${"a".repeat(600)}`)).toBe("/login?next=%2Fwatchlist");
  });

  it("is plain /login for a path safeNextPath rejects", () => {
    expect(loginHref("//evil.example")).toBe("/login");
    expect(loginHref("/\\evil.example")).toBe("/login");
    expect(loginHref(`/${"a".repeat(600)}`)).toBe("/login");
    expect(loginHref("")).toBe("/login");
  });
});
