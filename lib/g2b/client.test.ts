import { describe, expect, it } from "vitest";
import { createG2bClient, normalizeServiceKey, retryAfterMs } from "./client";
import { G2bDeadlineError, G2bKeyError, G2bQuotaError } from "./envelope";
import { BID_SERVICE, OPS, REQUEST_INTERVAL_MS, THROTTLE_PAUSES_MS } from "./spec";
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

  it("drops to 100 rows per page if 999 is rejected with 07, for that operation only", async () => {
    const { c, calls } = client((u) =>
      u.searchParams.get("numOfRows") === "999" && u.pathname.endsWith("getBidPblancListInfoServc02")
        ? { body: errorEnvelope("07", "입력범위값 초과 에러") }
        : { body: okEnvelope(rows(3)) },
    );
    const r = await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(r.items).toHaveLength(3);
    await c.list(BID_SERVICE, OPS.bidListServc, params);
    await c.list(BID_SERVICE, OPS.bidRegion, params);
    expect(calls.map((u) => [u.pathname.split("/").pop(), u.searchParams.get("numOfRows")])).toEqual([
      ["getBidPblancListInfoServc02", "999"],
      ["getBidPblancListInfoServc02", "100"],
      ["getBidPblancListInfoServc02", "100"],
      ["getBidPblancListInfoPrtcptPsblRgn02", "999"],
    ]);
  });

  it("keeps 999 when 100 is rejected with 07 too (the window was out of range, not the page size)", async () => {
    let windowOk = false;
    const { c, calls } = client(() => (windowOk ? { body: okEnvelope(rows(2)) } : { body: errorEnvelope("07", "입력범위값 초과 에러") }));
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params)).rejects.toMatchObject({ kind: "range", code: "07" });
    windowOk = true;
    await c.list(BID_SERVICE, OPS.bidListServc, params);
    expect(calls.map((u) => u.searchParams.get("numOfRows"))).toEqual(["999", "100", "999"]);
  });

  it("does not change the page size on other parameter errors", async () => {
    const { c, calls } = client(() => ({ body: errorEnvelope("10", "잘못된 요청 파라미터 에러") }));
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params)).rejects.toMatchObject({ kind: "param" });
    expect(calls.map((u) => u.searchParams.get("numOfRows"))).toEqual(["999"]);
  });

  it("sends nothing after the deadline and does not retry past it", async () => {
    const { c, calls } = client(() => ({ status: 503, body: "busy" }), { backoffMs: 60_000 });
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params, { deadline: Date.now() - 1 })).rejects.toBeInstanceOf(G2bDeadlineError);
    expect(calls).toHaveLength(0);
    // A 60 s backoff would end after a deadline 5 s away: the 503 is reported without a retry.
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params, { deadline: Date.now() + 5_000 })).rejects.toMatchObject({ kind: "server" });
    expect(calls).toHaveLength(1);
  });

  it("aborts a request in flight at the deadline", async () => {
    const slow = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const c = createG2bClient({ serviceKey: KEY, fetch: slow, sleep: async () => {} });
    const started = Date.now();
    await expect(c.list(BID_SERVICE, OPS.bidListServc, params, { deadline: Date.now() + 50 })).rejects.toBeInstanceOf(G2bDeadlineError);
    expect(Date.now() - started).toBeLessThan(5_000);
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

describe("request pace and rate limits", () => {
  /** A clock that moves only when the client sleeps; `starts` are the request times. */
  function paced(handler: (n: number, at: number) => { status?: number; body: string; headers?: { [k: string]: string } }) {
    let t = 1_000_000;
    const timers: { at: number; go: () => void }[] = [];
    let running = false;
    // Wake sleepers in time order, after everything runnable has run.
    const drain = async () => {
      if (running) return;
      running = true;
      for (;;) {
        await new Promise((r) => setTimeout(r, 0));
        if (timers.length === 0) break;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift()!;
        t = Math.max(t, next.at);
        next.go();
      }
      running = false;
    };
    const starts: number[] = [];
    const logs: string[] = [];
    const impl = (async () => {
      starts.push(t);
      const r = handler(starts.length, t);
      return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
    }) as unknown as typeof fetch;
    const c = createG2bClient({
      serviceKey: KEY,
      fetch: impl,
      now: () => t,
      sleep: (ms) => new Promise<void>((go) => (timers.push({ at: t + ms, go }), void drain())),
      log: (l) => logs.push(l),
    });
    const ask = (i: number, deadline?: number) => c.list(BID_SERVICE, OPS.bidListServc, { inqryDiv: "2", bidNtceNo: `R26BK${i}` }, { maxPages: 1, deadline });
    return { ask, starts, logs, now: () => t };
  }
  const ok = { body: okEnvelope(rows(1)) };
  const limited = { status: 429, body: "" };

  it("starts requests at least the interval apart, however many are asked for at once", async () => {
    const { ask, starts } = paced(() => ok);
    await Promise.all(Array.from({ length: 6 }, (_, i) => ask(i)));
    expect(starts).toHaveLength(6);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(REQUEST_INTERVAL_MS);
  });

  it("answers every lookup when the limit lifts during a pause, with one pause for the whole burst", async () => {
    // Requests 3 to 5 are refused, whatever is asked; the pause ends the limit.
    const { ask, starts, logs } = paced((n) => (n >= 3 && n <= 5 ? limited : ok));
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => ask(i)));
    expect(results.every((r) => r.items.length === 1)).toBe(true);
    const pauses = logs.filter((l) => l.includes("rate limited"));
    expect(pauses.length).toBeGreaterThanOrEqual(1);
    expect(pauses.length).toBeLessThanOrEqual(THROTTLE_PAUSES_MS.length);
    const gaps = starts.slice(1).map((s, i) => s - starts[i]);
    expect(Math.max(...gaps)).toBeGreaterThanOrEqual(THROTTLE_PAUSES_MS[0] - REQUEST_INTERVAL_MS);
  });

  it("gives up after the last pause, then fails later requests at once until one succeeds", async () => {
    let blocked = true;
    const { ask, starts, now } = paced(() => (blocked ? limited : ok));
    const began = now();
    await expect(ask(1)).rejects.toMatchObject({ kind: "throttle", httpStatus: 429 });
    expect(starts).toHaveLength(THROTTLE_PAUSES_MS.length + 1);
    expect(now() - began).toBeGreaterThanOrEqual(THROTTLE_PAUSES_MS.reduce((a, b) => a + b, 0));
    await expect(ask(2)).rejects.toMatchObject({ kind: "throttle" });
    expect(starts).toHaveLength(THROTTLE_PAUSES_MS.length + 2);
    blocked = false;
    await ask(3);
    blocked = true;
    await expect(ask(4)).rejects.toMatchObject({ kind: "throttle" }); // the pauses are available again
    expect(starts).toHaveLength(THROTTLE_PAUSES_MS.length * 2 + 4);
  });

  it("waits as long as Retry-After asks when that is longer than its own pause", async () => {
    const { ask, starts } = paced((n) => (n === 1 ? { ...limited, headers: { "retry-after": "25" } } : ok));
    await ask(1);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(25_000);
  });

  it("does not wait out a pause that ends after the deadline", async () => {
    const { ask, starts, now } = paced(() => limited);
    await expect(ask(1, now() + 5_000)).rejects.toMatchObject({ kind: "throttle" });
    expect(starts).toHaveLength(1);
  });

  it("reads Retry-After as seconds or a date", () => {
    const at = Date.parse("2026-12-28T03:23:00Z");
    expect(retryAfterMs("7", at)).toBe(7_000);
    expect(retryAfterMs("Mon, 28 Dec 2026 03:23:30 GMT", at)).toBe(30_000);
    expect([retryAfterMs(null, at), retryAfterMs("0", at), retryAfterMs("soon", at)]).toEqual([undefined, undefined, undefined]);
  });
});

describe("normalizeServiceKey", () => {
  it("decodes an Encoding key once and leaves a Decoding key alone", () => {
    expect(normalizeServiceKey("abc%2Bdef%3D%3D")).toBe("abc+def==");
    expect(normalizeServiceKey(" abc+def== ")).toBe("abc+def==");
  });
});
