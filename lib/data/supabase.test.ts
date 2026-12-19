import { beforeEach, describe, expect, it, vi } from "vitest";
import { bidToRow, prespecToRow, toJson } from "../db/mappers";
import { getDemoData } from "../demo";
import { fakeSupabase, type FakeCall, type FakeResult } from "../supabase/fake";
import { fakePostgrest, type PgCall } from "./fake-postgrest";

const createClient = vi.fn();
vi.mock("../supabase/server", () => ({ createClient: () => createClient() }));
// The shared notice list is read with the anon client; here it is the same fake.
vi.mock("../supabase/public", () => ({ createPublicClient: () => createClient() }));

const { createSupabaseSource } = await import("./supabase");
const { CLOSED_GRACE_MS, LIST_LIMIT } = await import("./source");
const { clearSharedFeed, FEED_TTL_MS } = await import("./feed-cache");

const demo = getDemoData(new Date());
const bidRows = demo.bids.slice(0, 3).map((b) => ({ ...bidToRow(b), is_sw: true, collected_at: b.postedAt }));
const prespecRows = demo.prespecs.slice(0, 2).map((p) => ({ ...prespecToRow(p), collected_at: p.postedAt }));

/** fakeSupabase has no `.in()`: record it as an "eq" filter on `in:<column>`. */
function withIn<F extends ReturnType<typeof fakeSupabase>>(fake: F): F {
  const from = fake.client.from;
  fake.client.from = (table: string) => {
    const b = from(table);
    return Object.assign(b, { in: (column: string, values: unknown) => b.eq(`in:${column}`, values) });
  };
  return fake;
}

const inFilter = (call: FakeCall, column: string) => call.filters.find((f) => f[0] === "eq" && f[1] === `in:${column}`)?.[2] as string[] | undefined;

function answer(call: FakeCall): FakeResult {
  if (call.op === "rpc") return { data: "2026-11-30T03:10:00+00:00", error: null };
  if (call.table === "bids_current") return { data: bidRows.map((r) => ({ ...r, cancelled: false })), error: null };
  if (call.table === "bids") return { data: call.single ? bidRows[0] : bidRows, error: null };
  if (call.table === "prespecs") return { data: prespecRows, error: null };
  if (call.table === "profiles") return { data: null, error: null };
  if (call.table === "watchlist") return { data: [{ bid_id: "b01" }, { bid_id: "b03" }], error: null };
  return { data: [], error: null };
}

beforeEach(() => {
  createClient.mockReset();
  clearSharedFeed();
});

const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

/** `n` open notices (one 차수 each) closing an hour apart from `fromHours` on. */
function manyRows(n: number, over: (i: number) => Partial<(typeof bidRows)[number]> = () => ({}), fromHours = 1) {
  return Array.from({ length: n }, (_, i) => {
    const no = `R26BK${String(i).padStart(8, "0")}`;
    return { ...bidRows[0]!, id: `${no}-000`, bid_no: no, bid_ord: "000", notice_kind: "등록공고", close_at: inHours(fromHours + i), ...over(i) };
  });
}
const current = <R extends object>(rows: R[]) => rows.map((r) => ({ ...r, cancelled: false }));

async function listWith(db: ReturnType<typeof fakePostgrest>) {
  clearSharedFeed();
  createClient.mockResolvedValue(db.client);
  return (await createSupabaseSource())!.listBids();
}

const filter = (call: PgCall, op: string, column?: string) => call.filters.find((f) => f[0] === op && (column === undefined || f[1] === column));

describe("createSupabaseSource", () => {
  it("returns null when Supabase is not configured", async () => {
    createClient.mockResolvedValue(null);
    expect(await createSupabaseSource()).toBeNull();
  });

  it("lists the current 차수 of open notices from bids_current, closing soonest first, with list columns only", async () => {
    const db = fakePostgrest({ tables: { bids_current: current(bidRows) } });
    createClient.mockResolvedValue(db.client);
    const ds = (await createSupabaseSource())!;
    const { bids, truncated } = await ds.listBids();
    expect(ds.mode).toBe("live");
    expect(truncated).toBe(false);
    expect(bids.map((b) => b.id).sort()).toEqual(bidRows.map((r) => r.id).sort());
    expect(bids.every((b) => b.source === "live" && b.summary === "" && b.scope.length === 0)).toBe(true);
    for (let i = 1; i < bids.length; i++) expect(Date.parse(bids[i - 1]!.closeAt)).toBeLessThanOrEqual(Date.parse(bids[i]!.closeAt));
    const call = db.calls[0]!;
    expect(call.table).toBe("bids_current");
    // Of `raw` only the small swReasons list is read (why the notice counts as SW).
    expect(call.columns).not.toMatch(/(?:^|,)raw(?:,|$)|extraction_meta|summary|scope|attachments|notice_url|\*/);
    expect(call.columns.split(",")).toContain("sw_reasons:raw->swReasons");
    expect(call.columns).toMatch(/\brequirements\b/);
    expect(call.count).toBe("exact");
    // Open notices only: one that closed no page shows must not take a slot.
    const since = Date.now() - Date.parse(String(filter(call, "gte", "close_at")![2]));
    expect(since).toBeGreaterThanOrEqual(0);
    expect(since).toBeLessThan(60_000);
    expect(call.filters).toContainEqual(["eq", "cancelled", false]);
    expect(call.filters).toContainEqual(["eq", "is_sw", true]);
    expect(call.filters).toContainEqual(["order", "close_at", { ascending: true }]);
    expect(call.filters).toContainEqual(["order", "id", { ascending: true }]);
    expect(call.filters).toContainEqual(["range", 0, 999]);
    expect(db.calls).toHaveLength(1);
  });

  it("gives no slot to a notice that already closed, though bids_current still holds it for a day", async () => {
    const rows = manyRows(3, (i) => (i === 0 ? { close_at: inHours(-2) } : {}));
    const { bids } = await listWith(fakePostgrest({ tables: { bids_current: current(rows) } }));
    expect(bids.map((b) => b.id)).toEqual([rows[1]!.id, rows[2]!.id]);
  });

  it("reads the collector's SW reasons from raw into the list and the detail, and nothing else of raw", async () => {
    const titleOnly = { ...bidRows[0]!, raw: { swReasons: ["공고명 '정보시스템'"], bidNtceNm: "원문 항목" } };
    const plain = { ...bidRows[1]!, raw: { bidNtceNm: "원문 항목" } };
    const rows = [titleOnly, plain];
    const db = fakePostgrest({ tables: { bids_current: current(rows), bids: rows } });
    createClient.mockResolvedValue(db.client);
    const ds = (await createSupabaseSource())!;
    const listed = (await ds.listBids()).bids;
    expect(listed.find((b) => b.id === titleOnly.id)?.swReasons).toEqual(["공고명 '정보시스템'"]);
    expect(listed.find((b) => b.id === plain.id)?.swReasons).toBeUndefined();
    const detail = await ds.getBid(titleOnly.id);
    expect(detail?.swReasons).toEqual(["공고명 '정보시스템'"]);
    expect(JSON.stringify(detail)).not.toContain("원문 항목");
  });

  it("leaves rows the collector marked not-SW out of the feed, but still opens and resolves them by id", async () => {
    const notSw = { ...bidRows[1]!, is_sw: false };
    const rows = [{ ...bidRows[0]!, is_sw: true }, notSw];
    const db = fakePostgrest({ tables: { bids_current: current(rows), bids: rows } });
    createClient.mockResolvedValue(db.client);
    const ds = (await createSupabaseSource())!;
    expect((await ds.listBids()).bids.map((b) => b.id)).toEqual([bidRows[0]!.id]);
    expect((await ds.getBid(notSw.id))?.id).toBe(notSw.id);
    expect((await ds.getWatchedBids([notSw.id]))[0]).toMatchObject({ id: notSw.id, state: "open" });
  });

  it("reads past Supabase's Max rows (1,000) in pages, so notices closing later are not left out", async () => {
    // 1,463 open notices: the 463 closing latest used to fall out of the feed.
    const db = fakePostgrest({ tables: { bids_current: current(manyRows(1463)) } });
    const { bids, truncated } = await listWith(db);
    expect(bids).toHaveLength(1463);
    expect(truncated).toBe(false);
    expect(bids.at(-1)!.id).toBe(`R26BK${String(1462).padStart(8, "0")}-000`);
    expect(db.calls.map((c) => filter(c, "range")!.slice(1))).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    // Only the first page asks for the exact count.
    expect(db.calls.map((c) => c.count)).toEqual(["exact", undefined]);
  });

  it("reports a cut list past LIST_LIMIT, keeping the ones that close soonest", async () => {
    const over = fakePostgrest({ tables: { bids_current: current(manyRows(LIST_LIMIT + 500)) } });
    const cut = await listWith(over);
    expect(over.calls.reduce((n, c) => n + c.returned, 0)).toBe(LIST_LIMIT);
    expect(cut.bids).toHaveLength(LIST_LIMIT);
    expect(cut.truncated).toBe(true);
    expect(cut.bids.at(-1)!.id).toBe(`R26BK${String(LIST_LIMIT - 1).padStart(8, "0")}-000`);

    const exact = await listWith(fakePostgrest({ tables: { bids_current: current(manyRows(LIST_LIMIT)) } }));
    expect(exact.bids).toHaveLength(LIST_LIMIT);
    expect(exact.truncated).toBe(false);
  });

  it("keeps reading when the owner set Max rows below the page size", async () => {
    const db = fakePostgrest({ maxRows: 400, tables: { bids_current: current(manyRows(600)) } });
    const { bids, truncated } = await listWith(db);
    expect(bids).toHaveLength(600);
    expect(truncated).toBe(false);
    expect(db.calls.map((c) => filter(c, "range")![1])).toEqual([0, 400]);
  });

  it("falls back to the older bids query, logging once, while 0004 is not applied", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let run = 0; run < 2; run++) {
      const db = fakePostgrest({ tables: { bids: bidRows } });
      const { bids, truncated } = await listWith(db);
      expect(bids).toHaveLength(bidRows.length);
      expect(truncated).toBe(false);
      const legacy = db.calls[1]!;
      expect(legacy.table).toBe("bids");
      expect(legacy.count).toBe("exact");
      expect(legacy.filters).toContainEqual(["order", "close_at", { ascending: true }]);
      expect(legacy.filters).toContainEqual(["eq", "is_sw", true]);
      expect(legacy.filters).toContainEqual(["range", 0, 999]);
      // 차수 that closed in the last day are read, so they can still hide an earlier one.
      const window = Date.now() - Date.parse(String(filter(legacy, "gte", "close_at")![2]));
      expect(window).toBeGreaterThanOrEqual(CLOSED_GRACE_MS);
      expect(window).toBeLessThan(CLOSED_GRACE_MS + 60_000);
    }
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("bids_current"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("reads the older query in pages under Max rows, so a later 차수 on the second page still wins", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // 800 공고번호, each amended: 차수 001 moved the deadline 900 hours later,
    // so most 001 rows sort after the first 1,000 rows.
    const first = manyRows(800);
    const amended = first.map((r) => ({ ...r, id: `${r.bid_no}-001`, bid_ord: "001", notice_kind: "변경공고", close_at: inHours(901 + Number(r.bid_no.slice(5))) }));
    const db = fakePostgrest({ tables: { bids: [...first, ...amended] } });
    const { bids, truncated } = await listWith(db);
    expect(db.calls.slice(1).map((c) => filter(c, "range")!.slice(1))).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(bids).toHaveLength(800);
    expect(bids.every((b) => b.ord === "001")).toBe(true);
    expect(truncated).toBe(false);
    vi.restoreAllMocks();
  });

  it("follows the rows actually returned when Max rows is lower than a page, and reports a cut", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = fakePostgrest({ maxRows: 300, tables: { bids: manyRows(700) } });
    const all = await listWith(db);
    expect(all.bids).toHaveLength(700);
    expect(all.truncated).toBe(false);
    expect(db.calls.slice(1).map((c) => filter(c, "range")![1])).toEqual([0, 300, 600]);

    // More rows than the older query reads at most (2 × LIST_LIMIT): cut.
    const big = await listWith(fakePostgrest({ tables: { bids: manyRows(2 * LIST_LIMIT + 10) } }));
    expect(big.bids).toHaveLength(LIST_LIMIT);
    expect(big.truncated).toBe(true);
    // More open 공고번호 than LIST_LIMIT, all read: cut too.
    const wide = await listWith(fakePostgrest({ tables: { bids: manyRows(LIST_LIMIT + 10) } }));
    expect(wide.bids).toHaveLength(LIST_LIMIT);
    expect(wide.truncated).toBe(true);
    vi.restoreAllMocks();
  });

  it("lists no notice whose latest 차수 already closed, on the older query too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [open] = manyRows(1);
    // 차수 001 moved the deadline earlier, and it passed two hours ago.
    const closedLater = { ...open!, id: `${open!.bid_no}-001`, bid_ord: "001", close_at: inHours(-2) };
    const { bids } = await listWith(fakePostgrest({ tables: { bids: [open!, closedLater] } }));
    expect(bids).toEqual([]);
    vi.restoreAllMocks();
  });

  it("answers whether a notice is open from the shared list, so a page that lists them reads the database once", async () => {
    const db = fakePostgrest({ tables: { bids_current: current(manyRows(5)) } });
    createClient.mockResolvedValue(db.client);
    const ds = (await createSupabaseSource())!;
    expect(await ds.hasOpenBids()).toBe(true);
    expect((await ds.listBids()).bids).toHaveLength(5);
    expect(db.calls).toHaveLength(1);
    const read = db.calls[0]!;
    expect(read.table).toBe("bids_current");
    expect(read.filters).toContainEqual(["eq", "is_sw", true]);
    expect(read.filters).toContainEqual(["eq", "cancelled", false]);
    expect(Date.now() - Date.parse(String(filter(read, "gte", "close_at")![2]))).toBeLessThan(60_000);

    clearSharedFeed();
    const closedOnly = fakePostgrest({ tables: { bids_current: current(manyRows(2, () => ({ close_at: inHours(-3) }))) } });
    createClient.mockResolvedValue(closedOnly.client);
    expect(await (await createSupabaseSource())!.hasOpenBids()).toBe(false);
  });

  describe("the open notice list is shared between requests", () => {
    it("reads it once for a burst of page views at the same time", async () => {
      const db = fakePostgrest({ tables: { bids_current: current(manyRows(3)) } });
      createClient.mockResolvedValue(db.client);
      const sources = await Promise.all(Array.from({ length: 11 }, () => createSupabaseSource()));
      const lists = await Promise.all(sources.map((ds) => ds!.listBids()));
      expect(lists.every((l) => l.bids.length === 3)).toBe(true);
      expect(db.calls).toHaveLength(1);
    });

    it("reuses the read for a minute, then reads again", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const db = fakePostgrest({ tables: { bids_current: current(manyRows(3)) } });
        createClient.mockResolvedValue(db.client);
        await (await createSupabaseSource())!.listBids();
        vi.setSystemTime(Date.now() + FEED_TTL_MS - 1_000);
        await (await createSupabaseSource())!.listBids();
        expect(db.calls).toHaveLength(1);
        vi.setSystemTime(Date.now() + 2_000);
        await (await createSupabaseSource())!.listBids();
        expect(db.calls).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops a notice that closed after the shared read", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        // The first notice closes 30 seconds from now.
        const rows = manyRows(2, (i) => (i === 0 ? { close_at: new Date(Date.now() + 30_000).toISOString() } : {}));
        const db = fakePostgrest({ tables: { bids_current: current(rows) } });
        createClient.mockResolvedValue(db.client);
        expect((await (await createSupabaseSource())!.listBids()).bids).toHaveLength(2);
        vi.setSystemTime(Date.now() + 40_000);
        expect((await (await createSupabaseSource())!.listBids()).bids.map((b) => b.id)).toEqual([rows[1]!.id]);
        expect(db.calls).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not keep a failed read: the next request reads again", async () => {
      const down = fakePostgrest({ tables: {}, errors: { bids_current: { code: "57014", message: "canceling statement due to statement timeout" } } });
      createClient.mockResolvedValue(down.client);
      await expect((await createSupabaseSource())!.listBids()).rejects.toThrow(/statement timeout/);
      const up = fakePostgrest({ tables: { bids_current: current(manyRows(2)) } });
      createClient.mockResolvedValue(up.client);
      expect((await (await createSupabaseSource())!.listBids()).bids).toHaveLength(2);
      expect(up.calls).toHaveLength(1);
    });
  });

  it("probes the bids table while 0004 is not applied, and throws when the probe fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacy = fakePostgrest({ tables: { bids: manyRows(2) } });
    createClient.mockResolvedValue(legacy.client);
    expect(await (await createSupabaseSource())!.hasOpenBids()).toBe(true);
    // A few open rows that are not 취소공고, then the 차수 of their 공고번호; never the list.
    expect(legacy.calls.map((c) => c.table)).toEqual(["bids_current", "bids", "bids"]);
    const [, probe, ords] = legacy.calls;
    expect(probe!.columns).not.toMatch(/requirements|title/);
    expect(probe!.filters).toContainEqual(["eq", "is_sw", true]);
    expect(probe!.filters).toContainEqual(["or", "notice_kind.is.null,notice_kind.not.like.*취소*"]);
    expect(filter(probe!, "limit")![1]).toBeLessThanOrEqual(20);
    expect(filter(ords!, "in", "bid_no")![2]).toEqual(manyRows(2).map((r) => r.bid_no));
    expect(Date.now() - CLOSED_GRACE_MS - Date.parse(String(filter(ords!, "gte", "close_at")![2]))).toBeLessThan(60_000);

    const down = fakePostgrest({ tables: {}, errors: { bids_current: { code: "57014", message: "canceling statement due to statement timeout" } } });
    createClient.mockResolvedValue(down.client);
    await expect((await createSupabaseSource())!.hasOpenBids()).rejects.toThrow(/statement timeout/);
    vi.restoreAllMocks();
  });

  describe("before 0004, the probe agrees with the list", () => {
    /** hasOpenBids() and listBids() on the same pre-0004 rows. */
    async function both(rows: ReturnType<typeof manyRows>) {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const db = fakePostgrest({ tables: { bids: rows } });
      createClient.mockResolvedValue(db.client);
      const ds = (await createSupabaseSource())!;
      const out = { probe: await ds.hasOpenBids(), listed: (await ds.listBids()).bids.length, calls: db.calls.length };
      vi.restoreAllMocks();
      return out;
    }
    const cancelledAs = (r: ReturnType<typeof manyRows>[number]) => ({ ...r, id: `${r.bid_no}-001`, bid_ord: "001", notice_kind: "취소공고" });

    it("finds nothing when every open notice is cancelled, with or without its earlier 차수", async () => {
      // Only the 취소공고 rows were collected.
      expect(await both(manyRows(3).map(cancelledAs))).toMatchObject({ probe: false, listed: 0 });
      // The usual case: the 등록공고 (000) is still open, and the 취소공고 (001) is its latest 차수.
      const rows = manyRows(3);
      expect(await both([...rows, ...rows.map(cancelledAs)])).toMatchObject({ probe: false, listed: 0 });
    });

    it("finds nothing when a newer 차수 that already closed replaced every open one", async () => {
      const rows = manyRows(3);
      const closed = rows.map((r) => ({ ...r, id: `${r.bid_no}-001`, bid_ord: "001", notice_kind: "변경공고", close_at: inHours(-2) }));
      expect(await both([...rows, ...closed])).toMatchObject({ probe: false, listed: 0 });
      // A null notice_kind is not a 취소공고.
      expect(await both(manyRows(1, () => ({ notice_kind: null })))).toMatchObject({ probe: true, listed: 1 });
    });

    it("reads the list itself only when every row it checked was replaced", async () => {
      // 25 notices closing soonest are each replaced by a closed 차수; one open notice closes after them.
      const replaced = manyRows(25);
      const closed = replaced.map((r) => ({ ...r, id: `${r.bid_no}-001`, bid_ord: "001", close_at: inHours(-1) }));
      const later = manyRows(1, () => ({ id: "R26BK99999999-000", bid_no: "R26BK99999999" }), 500);
      const out = await both([...replaced, ...closed, ...later]);
      expect(out).toMatchObject({ probe: true, listed: 1 });
      const none = await both([...replaced, ...closed]);
      expect(none).toMatchObject({ probe: false, listed: 0 });
    });
  });

  it("throws with the database message when a list query fails", async () => {
    const db = fakePostgrest({ tables: {}, errors: { bids_current: { code: "42501", message: "permission denied" } } });
    await expect(listWith(db)).rejects.toThrow(/bids_current 조회 실패: permission denied/);
  });

  it("reads watched notices by id, with the newest 차수 of each 공고번호", async () => {
    const [a, b] = bidRows;
    const newer = { id: `${b!.bid_no}-001`, bid_no: b!.bid_no, bid_ord: "001", notice_kind: "변경공고", close_at: b!.close_at, open_at: null, collected_at: b!.collected_at };
    const fake = withIn(
      fakeSupabase({
        handle: (c) => {
          if (c.table !== "bids") return answer(c);
          const ids = inFilter(c, "id");
          if (ids) return { data: bidRows.filter((r) => ids.includes(r.id)), error: null };
          const nos = inFilter(c, "bid_no") ?? [];
          const ords = bidRows.map((r) => ({ id: r.id, bid_no: r.bid_no, bid_ord: r.bid_ord, notice_kind: r.notice_kind, close_at: r.close_at, open_at: r.open_at, collected_at: r.collected_at }));
          return { data: [...ords, newer].filter((r) => nos.includes(r.bid_no)), error: null };
        },
      }),
    );
    createClient.mockResolvedValue(fake.client);
    const out = await (await createSupabaseSource())!.getWatchedBids([b!.id, "R26BK99999999-000", a!.id, a!.id, "../bad"]);
    expect(out.map((w) => [w.id, w.state])).toEqual([
      [b!.id, "superseded"],
      ["R26BK99999999-000", "missing"],
      [a!.id, "open"],
    ]);
    expect(out[0]!.current).toMatchObject({ id: newer.id, ord: "001" });
    expect(inFilter(fake.calls[0]!, "id")).toEqual([b!.id, "R26BK99999999-000", a!.id]);
    expect(fake.calls[0]!.columns).not.toMatch(/(?:^|,)raw(?:,|$)|summary/);
    expect(inFilter(fake.calls[1]!, "bid_no")?.sort()).toEqual([a!.bid_no, b!.bid_no].sort());
    expect(fake.calls.slice(0, 2).every((c) => !c.filters.some((f) => f[1] === "is_sw"))).toBe(true);
    expect(await (await createSupabaseSource())!.getWatchedBids([])).toEqual([]);
  });

  it("reads the watchlist once per request", async () => {
    const fake = fakeSupabase({ user: { id: "u1" }, handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    await Promise.all([ds.getWatchlist(), ds.getWatchlist()]);
    expect(fake.calls.filter((c) => c.table === "watchlist")).toHaveLength(1);
  });

  it("reads one notice and pre-specs", async () => {
    const fake = fakeSupabase({ handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect((await ds.getBid(bidRows[0]!.id))?.id).toBe(bidRows[0]!.id);
    expect(fake.calls[0]!.filters).toContainEqual(["eq", "id", bidRows[0]!.id]);
    // The detail page shows which attachments were read; the OpenAPI item stays in the database.
    expect(fake.calls[0]!.columns).toMatch(/\bextraction_meta\b/);
    expect(fake.calls[0]!.columns).not.toMatch(/(?:^|,)raw(?:,|$)|\*/);
    expect(String(fake.calls[0]!.columns).split(",")).toContain("sw_reasons:raw->swReasons");
    // A notice later found not to be SW still opens by id.
    expect(fake.calls[0]!.filters.some((f) => f[1] === "is_sw")).toBe(false);
    expect(await ds.getBid("")).toBeNull();
    expect(await ds.getBid("../etc")).toBeNull();
    const prespecs = await ds.listPrespecs();
    expect(prespecs).toHaveLength(prespecRows.length);
    expect(fake.calls.at(-1)!.filters.find((f) => f[0] === "gte")?.[1]).toBe("opinion_close_at");
  });

  it("logs a failed pre-spec read and returns an empty list, but throws for a failed notice read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeSupabase({ handle: () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect(await ds.listPrespecs()).toEqual([]);
    expect(error).toHaveBeenCalled();
    await expect(ds.getBid(bidRows[0]!.id)).rejects.toThrow(/statement timeout/);
    error.mockRestore();
  });

  it("treats a visitor as signed out without querying their rows", async () => {
    const fake = fakeSupabase({ user: null, handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect(await ds.getViewer()).toEqual({ userId: null, email: null });
    expect(await ds.getProfile()).toMatchObject({ customized: false });
    expect(await ds.getWatchlist()).toEqual([]);
    expect(fake.calls.filter((c) => c.table === "profiles" || c.table === "watchlist")).toEqual([]);
  });

  it("reads the signed-in user's profile and watchlist", async () => {
    const saved = { ...demo.profile, companyName: "우리 회사" };
    const fake = fakeSupabase({
      user: { id: "u1", email: "a@example.com" },
      handle: (c) => (c.table === "profiles" ? { data: { profile: toJson(saved) }, error: null } : answer(c)),
    });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect(await ds.getViewer()).toEqual({ userId: "u1", email: "a@example.com" });
    const { profile, customized } = await ds.getProfile();
    expect(customized).toBe(true);
    expect(profile.companyName).toBe("우리 회사");
    expect(await ds.getWatchlist()).toEqual(["b01", "b03"]);
    for (const t of ["profiles", "watchlist"]) {
      expect(fake.calls.find((c) => c.table === t)!.filters).toContainEqual(["eq", "user_id", "u1"]);
    }
  });

  it("falls back to the demo profile when the stored one is unusable", async () => {
    const fake = fakeSupabase({
      user: { id: "u1" },
      handle: (c) => (c.table === "profiles" ? { data: { profile: "broken" }, error: null } : answer(c)),
    });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect(await ds.getProfile()).toMatchObject({ customized: false });
  });

  it("reads the last collection time through the RPC and tolerates its absence", async () => {
    const fake = fakeSupabase({ handle: answer });
    createClient.mockResolvedValue(fake.client);
    expect(await (await createSupabaseSource())!.lastCollectedAt()).toBe("2026-11-30T03:10:00+00:00");
    expect(fake.calls[0]).toMatchObject({ op: "rpc", table: "last_collected_at" });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missing = fakeSupabase({ handle: () => ({ data: null, error: { code: "PGRST202", message: "not found" } }) });
    createClient.mockResolvedValue(missing.client);
    expect(await (await createSupabaseSource())!.lastCollectedAt()).toBeNull();
    warn.mockRestore();
  });
});
