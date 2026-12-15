import { describe, expect, it } from "vitest";
import { buildCsp, createNonce } from "./csp";

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values] as [string, string[]];
    }),
  );
}

describe("buildCsp", () => {
  it("allows scripts only from this origin or with the nonce in production", () => {
    const d = directives(buildCsp({ nonce: "abc" }));
    expect(d.get("script-src")).toEqual(["'self'", "'nonce-abc'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("connect-src")).toEqual(["'self'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("frame-src")).toEqual(["'none'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    expect(d.has("upgrade-insecure-requests")).toBe(true);
  });

  it("never allows eval or inline scripts outside development", () => {
    for (const preview of [false, true]) {
      const script = directives(buildCsp({ nonce: "n", preview })).get("script-src")!;
      expect(script).not.toContain("'unsafe-eval'");
      expect(script).not.toContain("'unsafe-inline'");
    }
  });

  it("allows the Google web fonts linked in the root layout", () => {
    const d = directives(buildCsp({ nonce: "n" }));
    expect(d.get("style-src")).toContain("https://fonts.googleapis.com");
    expect(d.get("font-src")).toContain("https://fonts.gstatic.com");
  });

  it("adds eval, the hot-reload socket and the analytics debug script in development", () => {
    const d = directives(buildCsp({ nonce: "n", dev: true }));
    expect(d.get("script-src")).toEqual(expect.arrayContaining(["'unsafe-eval'", "https://va.vercel-scripts.com"]));
    expect(d.get("connect-src")).toContain("ws:");
    expect(d.has("upgrade-insecure-requests")).toBe(false);
  });

  it("lets the Vercel toolbar load on preview deployments only", () => {
    expect(buildCsp({ nonce: "n" })).not.toContain("vercel.live");
    const d = directives(buildCsp({ nonce: "n", preview: true }));
    for (const name of ["script-src", "connect-src", "frame-src", "img-src", "style-src", "font-src"]) {
      expect(d.get(name)).toContain("https://vercel.live");
    }
  });
});

describe("createNonce", () => {
  it("is fresh base64 every time", () => {
    const a = createNonce();
    const b = createNonce();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});
