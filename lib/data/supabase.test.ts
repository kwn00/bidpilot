import { beforeEach, describe, expect, it, vi } from "vitest";
import { bidToRow, prespecToRow, toJson } from "../db/mappers";
import { getDemoData } from "../demo";
import { fakeSupabase, type FakeCall, type FakeResult } from "../supabase/fake";

const createClient = vi.fn();
vi.mock("../supabase/server", () => ({ createClient: () => createClient() }));

const { createSupabaseSource } = await import("./supabase");
const { LIST_LIMIT } = await import("./source");

const demo = getDemoData(new Date());
const bidRows = demo.bids.slice(0, 3).map((b) => ({ ...bidToRow(b), collected_at: b.postedAt }));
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

beforeEach(() => createClient.mockReset());

describe("createSupabaseSource", () => {
  it("returns null when Supabase is not configured", async () => {
    createClient.mockResolvedValue(null);
    expect(await createSupabaseSource()).toBeNull();
  });

  it("lists the current 차수 of open notices from bids_current, closing soonest first, with list columns only", async () => {
    const fake = fakeSupabase({ handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    const { bids, truncated } = await ds.listBids();
    expect(ds.mode).toBe("live");
    expect(truncated).toBe(false);
    expect(bids.map((b) => b.id).sort()).toEqual(bidRows.map((r) => r.id).sort());
    expect(bids.every((b) => b.source === "live" && b.summary === "" && b.scope.length === 0)).toBe(true);
    for (let i = 1; i < bids.length; i++) expect(Date.parse(bids[i - 1]!.closeAt)).toBeLessThanOrEqual(Date.parse(bids[i]!.closeAt));
    const call = fake.calls[0]!;
    expect(call.table).toBe("bids_current");
    expect(call.columns).not.toMatch(/\braw\b|extraction_meta|summary|scope|attachments|notice_url|\*/);
    expect(call.columns).toMatch(/\brequirements\b/);
    const gte = call.filters.find((f) => f[0] === "gte")!;
    expect(gte[1]).toBe("close_at");
    expect(Date.now() - Date.parse(String(gte[2]))).toBeGreaterThan(86_000_000);
    expect(call.filters).toContainEqual(["eq", "cancelled", false]);
    expect(call.filters).toContainEqual(["eq", "is_sw", true]);
    expect(call.filters).toContainEqual(["order", "close_at", { ascending: true }]);
    expect(call.filters).toContainEqual(["order", "id", { ascending: true }]);
    expect(call.filters).toContainEqual(["limit", LIST_LIMIT + 1]);
  });

  it("leaves rows the collector marked not-SW out of the feed, but still opens and resolves them by id", async () => {
    // The fake does not evaluate filters; answer as PostgREST would for is_sw = true.
    const notSw = { ...bidRows[1]!, is_sw: false };
    const rows = [{ ...bidRows[0]!, is_sw: true }, notSw];
    const swOnly = (c: FakeCall) => (c.filters.some((f) => f[0] === "eq" && f[1] === "is_sw" && f[2] === true) ? rows.filter((r) => r.is_sw) : rows);
    const fake = withIn(
      fakeSupabase({
        handle: (c) => {
          if (c.table === "bids_current") return { data: swOnly(c).map((r) => ({ ...r, cancelled: false })), error: null };
          if (c.table === "bids" && c.single) return { data: rows.find((r) => c.filters.some((f) => f[1] === "id" && f[2] === r.id)) ?? null, error: null };
          if (c.table === "bids") {
            const ids = inFilter(c, "id");
            const nos = inFilter(c, "bid_no");
            return { data: swOnly(c).filter((r) => (ids ? ids.includes(r.id) : nos ? nos.includes(r.bid_no) : true)), error: null };
          }
          return answer(c);
        },
      }),
    );
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect((await ds.listBids()).bids.map((b) => b.id)).toEqual([bidRows[0]!.id]);
    expect((await ds.getBid(notSw.id))?.id).toBe(notSw.id);
    expect((await ds.getWatchedBids([notSw.id]))[0]).toMatchObject({ id: notSw.id, state: "open" });
  });

  it("reports a cut list when more notices are open than the limit", async () => {
    const many = Array.from({ length: LIST_LIMIT + 1 }, (_, i) => ({
      ...bidRows[0]!,
      id: `R26BK${String(i).padStart(8, "0")}-000`,
      bid_no: `R26BK${String(i).padStart(8, "0")}`,
      cancelled: false,
    }));
    const fake = fakeSupabase({ handle: (c) => (c.table === "bids_current" ? { data: many, error: null } : answer(c)) });
    createClient.mockResolvedValue(fake.client);
    const { bids, truncated } = await (await createSupabaseSource())!.listBids();
    expect(bids).toHaveLength(LIST_LIMIT);
    expect(truncated).toBe(true);
  });

  it("falls back to the older bids query, logging once, while 0004 is not applied", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missingView = (c: FakeCall): FakeResult =>
      c.table === "bids_current"
        ? { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.bids_current' in the schema cache" } }
        : answer(c);
    for (let run = 0; run < 2; run++) {
      const fake = fakeSupabase({ handle: missingView });
      createClient.mockResolvedValue(fake.client);
      const { bids } = await (await createSupabaseSource())!.listBids();
      expect(bids).toHaveLength(bidRows.length);
      const legacy = fake.calls[1]!;
      expect(legacy.table).toBe("bids");
      expect(legacy.filters).toContainEqual(["order", "close_at", { ascending: true }]);
      expect(legacy.filters).toContainEqual(["eq", "is_sw", true]);
    }
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("bids_current"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("throws with the database message when a list query fails", async () => {
    const fake = fakeSupabase({ handle: () => ({ data: null, error: { code: "42501", message: "permission denied" } }) });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    await expect(ds.listBids()).rejects.toThrow(/bids_current 조회 실패: permission denied/);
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
    expect(fake.calls[0]!.columns).not.toMatch(/\braw\b|summary/);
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
