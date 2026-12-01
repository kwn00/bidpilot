import { describe, expect, it } from "vitest";
import { stripQuery } from "./WebAnalytics";

describe("WebAnalytics beforeSend", () => {
  it("drops query strings and fragments, so login codes never reach analytics", () => {
    const e = stripQuery({ type: "pageview", url: "https://bidpilot-ruby.vercel.app/auth/callback?code=secret&next=%2Fcompany#x" });
    expect(e.url).toBe("https://bidpilot-ruby.vercel.app/auth/callback");
    expect(stripQuery({ type: "pageview", url: "https://bidpilot-ruby.vercel.app/bids/R26BK01864156-000" }).url).toBe(
      "https://bidpilot-ruby.vercel.app/bids/R26BK01864156-000",
    );
  });

  it("passes through a value that is not a URL", () => {
    expect(stripQuery({ type: "pageview", url: "not a url" }).url).toBe("not a url");
  });
});
