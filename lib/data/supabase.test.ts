import { beforeEach, describe, expect, it, vi } from "vitest";
import { bidToRow, prespecToRow, toJson } from "../db/mappers";
import { getDemoData } from "../demo";
import { fakeSupabase, type FakeCall, type FakeResult } from "../supabase/fake";

const createClient = vi.fn();
vi.mock("../supabase/server", () => ({ createClient: () => createClient() }));

const { createSupabaseSource } = await import("./supabase");

const demo = getDemoData(new Date());
const bidRows = demo.bids.slice(0, 3).map((b) => ({ ...bidToRow(b), collected_at: b.postedAt }));
const prespecRows = demo.prespecs.slice(0, 2).map((p) => ({ ...prespecToRow(p), collected_at: p.postedAt }));

function answer(call: FakeCall): FakeResult {
  if (call.op === "rpc") return { data: "2026-11-30T03:10:00+00:00", error: null };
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

  it("lists open notices with explicit columns (no raw) and the closing filter", async () => {
    const fake = fakeSupabase({ handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    const bids = await ds.listBids();
    expect(ds.mode).toBe("live");
    expect(bids.map((b) => b.id).sort()).toEqual(bidRows.map((r) => r.id).sort());
    expect(bids.every((b) => b.source === "live")).toBe(true);
    const call = fake.calls[0]!;
    expect(call.table).toBe("bids");
    expect(call.columns).not.toMatch(/\braw\b|extraction_meta|\*/);
    const gte = call.filters.find((f) => f[0] === "gte")!;
    expect(gte[1]).toBe("close_at");
    expect(Date.now() - Date.parse(String(gte[2]))).toBeGreaterThan(86_000_000);
    expect(call.filters).toContainEqual(["order", "posted_at", { ascending: false, nullsFirst: false }]);
  });

  it("throws with the database message when a list query fails", async () => {
    const fake = fakeSupabase({ handle: () => ({ data: null, error: { code: "42501", message: "permission denied" } }) });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    await expect(ds.listBids()).rejects.toThrow(/bids 조회 실패: permission denied/);
  });

  it("reads one notice and pre-specs", async () => {
    const fake = fakeSupabase({ handle: answer });
    createClient.mockResolvedValue(fake.client);
    const ds = (await createSupabaseSource())!;
    expect((await ds.getBid(bidRows[0]!.id))?.id).toBe(bidRows[0]!.id);
    expect(fake.calls[0]!.filters).toContainEqual(["eq", "id", bidRows[0]!.id]);
    expect(await ds.getBid("")).toBeNull();
    const prespecs = await ds.listPrespecs();
    expect(prespecs).toHaveLength(prespecRows.length);
    expect(fake.calls.at(-1)!.filters.find((f) => f[0] === "gte")?.[1]).toBe("opinion_close_at");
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
