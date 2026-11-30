import { describe, expect, it } from "vitest";
import { createG2bClient, normalizeServiceKey } from "./client";
import { G2bKeyError, G2bQuotaError } from "./envelope";
import { BID_SERVICE, OPS } from "./spec";
import { errorEnvelope, gatewayXmlError, okEnvelope } from "./__fixtures__/g2b";

const KEY = "test+Key/With==Chars";

type Handler = (url: URL) => { status?: number; body: string } | Error;

function fakeFetch(handler: Handler) {
  const calls: URL[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    const r = handler(url);
    if (r instanceof Error) throw r;
    return new Response(r.body, { status: r.status ?? 200 });
  }) as typeof fetch;
  return { impl, calls };
}

const rows = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => ({ bidNtceNo: `R26BK${String(offset + i).padStart(8, "0")}`, bidNtceOrd: "000" }));

function client(handler: Handler, extra: Partial<Parameters<typeof createG2bClient>[0]> = {}) {
  const f = fakeFetch(handler);
  const logs: string[] = [];
  const c = createG2bClient({ serviceKey: KEY, fetch: f.impl, sleep: async () => {}, log: (l) => logs.push(l), ...extra });
  return { c, calls: f.calls, logs };
}

const params = { inqryDiv: "1", inqryBgnDt: "202611281435", inqryEndDt: "202611301435" };

describe("G2bClient.list", () => {
  it("sends the key encoded once, type=json and the documented page size", async () => {
    const { c, calls } = client(() => ({ body: okEnvelope(rows(2)) }));
    await c.list(BID_SERVICE, OPS.bidListServc, params);
    const u = calls[0];
    expect(u.pathname).toBe("/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServc02");
    expect(u.searchParams.get("serviceKey")).toBe(KEY);
    expect(u.search).toContain(`serviceKey=${encodeURIComponent(KEY).replace(/%20/g, "+")}`);
    expect(u.searchParams.get("type")).toBe("json");
    expect(u.searchParams.get("numOfRows")).toBe("999");
    expect(u.searchParams.get("inqryDiv")).toBe("1");
  });

  it("pages until totalCount", async () => {
    const total = 2100;
    const { c, calls } = client((u) => {
      const page = Number(u.searchParams.get("pageNo"));
      const size = Number(u.searchParams.get("numOfRows"));
      const n = Math.max(0, Math.min(size, total - (page - 1) * size));
      return { body: okEnvelope(rows(n, (page - 1) * size), total, page, size) };
    });
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.items).toHaveLength(total);
    expect(r.pages).toBe(3);
    expect(r.truncated).toBe(false);
    expect(new Set(r.items.map((i) => i.bidNtceNo)).size).toBe(total);
    expect(calls).toHaveLength(3);
  });

  it("stops at maxPages and reports truncation", async () => {
    const { c } = client((u) => ({ body: okEnvelope(rows(999), 5000, Number(u.searchParams.get("pageNo"))) }));
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params, { maxPages: 2 });
    expect(r.pages).toBe(2);
    expect(r.truncated).toBe(true);
  });

  it("03 gives an empty result", async () => {
    const { c } = client(() => ({ body: errorEnvelope("03", "데이터없음 에러") }));
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.items).toEqual([]);
    expect(r.totalCount).toBe(0);
  });

  it("retries network errors and 5xx twice, then succeeds", async () => {
    let n = 0;
    const { c, calls } = client(() => {
      n++;
      if (n === 1) return new TypeError("fetch failed");
      if (n === 2) return { status: 503, body: "Service Unavailable" };
      return { body: okEnvelope(rows(1)) };
    });
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.items).toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it("gives up after 2 retries", async () => {
    const { c, calls } = client(() => ({ status: 500, body: "boom" }));
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params)).rejects.toMatchObject({ kind: "server" });
    expect(calls).toHaveLength(3);
  });

  it("does not retry a quota error", async () => {
    const { c, calls } = client(() => ({ body: errorEnvelope("22", "LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR") }));
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params)).rejects.toBeInstanceOf(G2bQuotaError);
    expect(calls).toHaveLength(1);
  });

  it("falls back to the 2025 address when the v1.3 one says key not registered (30), and remembers it", async () => {
    const { c, calls, logs } = client((u) =>
      u.pathname.includes("BidPublicInfoService02")
        ? { body: gatewayXmlError("30", "SERVICE_KEY_IS_NOT_REGISTERED_ERROR") }
        : { body: okEnvelope(rows(1)) },
    );
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.variant).toBe("2025");
    expect(c.variantOf(BID_SERVICE)).toBe("2025");
    expect(calls.map((u) => u.pathname)).toEqual([
      "/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServc02",
      "/1230000/ad/BidPublicInfoService/getBidPblancListInfoServc",
    ]);
    await c.list(BID_SERVICE, OPS.bidLicenseLimit, params);
    expect(calls[2].pathname).toBe("/1230000/ad/BidPublicInfoService/getBidPblancListInfoLicenseLimit");
    expect(logs.join("\n")).toContain("trying the next one");
  });

  it("once settled, tries another address only for an operation that is missing there", async () => {
    const { c, calls } = client((u) =>
      u.pathname.endsWith("/getBidPblancListInfoLicenseLimit02") ? { status: 404, body: "Not Found" } : { body: okEnvelope(rows(1)) },
    );
    await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(c.variantOf(BID_SERVICE)).toBe("v1.3");
    const r = await c.list(BID_SERVICE, OPS.bidLicenseLimit, params);
    expect(r.variant).toBe("2025");
    expect(c.variantOf(BID_SERVICE)).toBe("v1.3");
    expect(calls.map((u) => u.pathname.split("/").pop())).toEqual([
      "getBidPblancListInfoServc02",
      "getBidPblancListInfoLicenseLimit02",
      "getBidPblancListInfoLicenseLimit",
    ]);
  });

  it("reports a key error with the 활용신청 hint when no address accepts the key", async () => {
    const { c } = client(() => ({ body: gatewayXmlError("30", "SERVICE_KEY_IS_NOT_REGISTERED_ERROR") }));
    const err = await c.list(BID_SERVICE, OPS.bidListServc, params).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(G2bKeyError);
    expect((err as Error).message).toContain("활용신청");
  });

  it("drops to 100 rows per page once if 999 is rejected with 07", async () => {
    const { c, calls } = client((u) =>
      u.searchParams.get("numOfRows") === "999" ? { body: errorEnvelope("07", "입력범위값 초과 에러") } : { body: okEnvelope(rows(3)) },
    );
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.items).toHaveLength(3);
    await c.list(BID_SERVICE, OPS.bidRegion, params);
    expect(calls.map((u) => u.searchParams.get("numOfRows"))).toEqual(["999", "100", "100"]);
  });

  it("never puts the key in errors or logs", async () => {
    const { c, logs } = client((u) => new TypeError(`connect failed for ${u.href}`));
    const err = (await c.list(BID_SERVICE, OPS.bidListServc, params).catch((e: unknown) => e)) as Error;
    const text = [err.message, ...logs].join("\n");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(encodeURIComponent(KEY));
    expect(text).toContain("serviceKey=***");
  });

  it("counts requests per operation", async () => {
    const { c } = client(() => ({ body: okEnvelope(rows(1)) }));
    await c.list(BID_SERVICE, OPS.bidListServc, params);
    await c.list(BID_SERVICE, OPS.bidRegion, params);
    expect(c.stats()).toEqual({ requests: 2, byOperation: { getBidPblancListInfoServc02: 1, getBidPblancListInfoPrtcptPsblRgn02: 1 } });
  });
});

describe("normalizeServiceKey", () => {
  it("decodes an Encoding key once and leaves a Decoding key alone", () => {
    expect(normalizeServiceKey("abc%2Bdef%3D%3D")).toBe("abc+def==");
    expect(normalizeServiceKey(" abc+def== ")).toBe("abc+def==");
  });
});
