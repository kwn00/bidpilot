import { describe, expect, it } from "vitest";
import { safeNextPath } from "./redirect";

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
