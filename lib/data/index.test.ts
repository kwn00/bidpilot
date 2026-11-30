import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bid } from "../domain/types";
import { getDemoData } from "../demo";
import type { DataSource } from "./source";

// How getDataSource() picks its source: live, demo, or demo notices with live
// accounts when Supabase is configured but has no notice to show.

const createSupabaseSource = vi.fn<() => Promise<DataSource | null>>();
vi.mock("./supabase", () => ({ createSupabaseSource: () => createSupabaseSource() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));

const { getDataSource, getLiveSource, listBidsOrNull, watchedFromAnySource } = await import("./index");

const LIVE_BID = { ...getDemoData().bids[0]!, id: "R26BK00012345-000", no: "R26BK00012345", source: "live" } as Bid;

function liveSource(over: Partial<DataSource> = {}): DataSource {
  return {
    mode: "live",
    listBids: vi.fn(async () => ({ bids: [LIVE_BID], truncated: false })),
    hasOpenBids: vi.fn(async () => true),
    getBid: vi.fn(async (id: string) => (id === LIVE_BID.id ? LIVE_BID : null)),
    listPrespecs: vi.fn(async () => []),
    getWatchedBids: vi.fn(async (ids: readonly string[]) => ids.map((id) => ({ id, state: "open" as const, bid: LIVE_BID }))),
    getViewer: vi.fn(async () => ({ userId: "u1", email: "a@example.com" })),
    getProfile: vi.fn(async () => ({ profile: { ...getDemoData().profile, companyName: "우리 회사" }, customized: true })),
    getWatchlist: vi.fn(async () => [LIVE_BID.id]),
    lastCollectedAt: vi.fn(async () => "2026-11-30T03:10:00Z"),
    ...over,
  };
}

beforeEach(() => {
  createSupabaseSource.mockReset();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getDataSource", () => {
  it("uses the demo source when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const ds = await getDataSource();
    expect(ds.mode).toBe("demo");
    expect(await ds.getViewer()).toEqual({ userId: null, email: null });
    expect(createSupabaseSource).not.toHaveBeenCalled();
  });

  it("chooses live data with a one-row probe, leaving the list to the pages that show it", async () => {
    const live = liveSource();
    createSupabaseSource.mockResolvedValue(live);
    const ds = await getDataSource();
    expect(ds.mode).toBe("live");
    expect(live.hasOpenBids).toHaveBeenCalledTimes(1);
    expect(live.listBids).not.toHaveBeenCalled();
    expect((await ds.listBids()).bids[0]!.id).toBe(LIVE_BID.id);
  });

  it.each([
    ["has no open notice", () => liveSource({ hasOpenBids: vi.fn(async () => false) })],
    ["cannot be read", () => liveSource({ hasOpenBids: vi.fn(async () => Promise.reject(new Error("timeout"))) })],
  ])("keeps the signed-in viewer and swaps only the notices when live data %s", async (_, make) => {
    const live = make();
    createSupabaseSource.mockResolvedValue(live);
    const ds = await getDataSource();
    expect(ds.mode).toBe("demo");
    expect(live.listBids).not.toHaveBeenCalled();
    expect(await ds.hasOpenBids()).toBe(true);
    expect((await ds.listBids()).bids.every((b) => b.source === "demo")).toBe(true);
    expect(await ds.getViewer()).toEqual({ userId: "u1", email: "a@example.com" });
    expect((await ds.getProfile()).profile.companyName).toBe("우리 회사");
    expect(await ds.getWatchlist()).toEqual([LIVE_BID.id]);
    expect((await ds.getBid("b01"))?.source).toBe("demo");
    // A saved live notice still opens from Supabase.
    expect((await ds.getBid(LIVE_BID.id))?.id).toBe(LIVE_BID.id);
    const watched = await ds.getWatchedBids(["b01", LIVE_BID.id]);
    expect(watched.map((w) => [w.id, w.bid?.source])).toEqual([
      ["b01", "demo"],
      [LIVE_BID.id, "live"],
    ]);
    expect(live.getWatchedBids).toHaveBeenCalledWith([LIVE_BID.id]);
  });

  it("falls back to demo data entirely when the Supabase client cannot be made", async () => {
    createSupabaseSource.mockRejectedValue(new Error("cookies unavailable"));
    const ds = await getDataSource();
    expect(ds.mode).toBe("demo");
    expect(await ds.getViewer()).toEqual({ userId: null, email: null });
  });
});

describe("listBidsOrNull", () => {
  it("passes the list through, and turns a failed read into null without switching the source", async () => {
    const live = liveSource({ listBids: vi.fn(async () => Promise.reject(new Error("statement timeout"))) });
    createSupabaseSource.mockResolvedValue(live);
    const ds = await getDataSource();
    expect(ds.mode).toBe("live");
    expect(await listBidsOrNull(ds, "today")).toBeNull();
    expect(console.error).toHaveBeenCalledWith("[today] notices unavailable:", "statement timeout");
    expect(await listBidsOrNull(liveSource(), "today")).toEqual({ bids: [LIVE_BID], truncated: false });
  });
});

describe("getLiveSource", () => {
  it("never answers with demo notices", async () => {
    createSupabaseSource.mockResolvedValue(liveSource({ hasOpenBids: vi.fn(async () => false) }));
    const live = await getLiveSource();
    expect(await live!.getBid("b01")).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await getLiveSource()).toBeNull();
  });
});

describe("watchedFromAnySource", () => {
  it("marks live ids missing when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const out = await watchedFromAnySource(["b03", LIVE_BID.id]);
    expect(out.map((w) => [w.id, w.state])).toEqual([
      ["b03", "open"],
      [LIVE_BID.id, "missing"],
    ]);
  });
});
