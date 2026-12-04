import { describe, expect, it } from "vitest";
import { demoProfile } from "@/lib/demo";
import { WATCH_KEYS, type KeyValueStore, type WatchView } from "./watch-store";
import { visitorToggle, visitorWorkspace, type WorkspaceInit } from "./workspace";

// The visitor steps WorkspaceProvider runs: loading this browser's copy after
// hydration (and on a change from another tab), and saving a bookmark click.
// The provider calls exactly these, so a page in any mode reads and writes
// the watchlist by each notice's origin.

const PROFILE_KEY = "bidpilot.profile.v1";
const demo = demoProfile(new Date("2026-12-01T01:00:00Z"));
const LIVE_A = "R26BK00000001-000";
const LIVE_B = "R26BK00000002-001";

const LIVE: WatchView = { mode: "live", liveAvailable: true };
/** Demo notices while Supabase is configured: live notices are briefly unavailable. */
const FALLBACK: WatchView = { mode: "demo", liveAvailable: true };
const DEMO_ONLY: WatchView = { mode: "demo", liveAvailable: false };

function memory(init: { [key: string]: unknown } = {}): KeyValueStore & { dump: () => { [key: string]: unknown } } {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    dump: () => Object.fromEntries([...m].map(([k, v]) => [k, JSON.parse(v) as unknown])),
  };
}

const readOnly = (store: KeyValueStore): KeyValueStore => ({
  ...store,
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
});

/** What the server sends a visitor: the demo profile, and the demo default list in demo mode. */
const serverInit = (watchlist: string[] = []): WorkspaceInit => ({ profile: demo, customized: false, watchlist });

describe("visitorWorkspace", () => {
  it("keeps a live watchlist on a page that shows demo notices for a while", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A, LIVE_B] });
    expect(visitorWorkspace(store, LIVE, serverInit(), demo).watchlist).toEqual([LIVE_A, LIVE_B]);
    // Before, demo mode read only the demo key, so the list and the nav count showed 0.
    expect(visitorWorkspace(store, FALLBACK, serverInit(["b01"]), demo).watchlist).toEqual([LIVE_A, LIVE_B, "b01"]);
    // Without Supabase a live id could only show as 찾을 수 없음: hidden, still stored.
    expect(visitorWorkspace(store, DEMO_ONLY, serverInit(["b01"]), demo).watchlist).toEqual(["b01"]);
    expect(store.dump()[WATCH_KEYS.live]).toEqual([LIVE_A, LIVE_B]);
  });

  it("reads lists an earlier version kept per page mode", () => {
    // A live notice saved while demo notices showed went to the demo key.
    const store = memory({ [WATCH_KEYS.demo]: ["b02", LIVE_A] });
    expect(visitorWorkspace(store, LIVE, serverInit(), demo).watchlist).toEqual([LIVE_A]);
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b02"] });
  });

  it("uses the stored profile, else the server's demo profile and list", () => {
    const empty = visitorWorkspace(memory(), FALLBACK, serverInit(["b01", "b03"]), demo);
    expect(empty).toEqual({ profile: demo, customized: false, watchlist: ["b01", "b03"] });
    const saved = visitorWorkspace(memory({ [PROFILE_KEY]: { ...demo, companyName: "우리 회사", size: "giant" } }), LIVE, serverInit(), demo);
    expect(saved.customized).toBe(true);
    expect(saved.profile).toMatchObject({ companyName: "우리 회사", size: demo.size });
  });

  it("never takes the demo company's 공통 참가자격 into a stored profile", () => {
    // The demo is judged as if it confirmed all three; a visitor's own profile confirms only what they ticked.
    expect(demo.declarations).toHaveLength(3);
    const { declarations: _omit, ...older } = demo;
    expect(visitorWorkspace(memory({ [PROFILE_KEY]: older }), LIVE, serverInit(), demo).profile.declarations).toEqual([]);
    expect(visitorWorkspace(memory({ [PROFILE_KEY]: { ...demo, declarations: [] } }), LIVE, serverInit(), demo).profile.declarations).toEqual([]);
    const some = visitorWorkspace(memory({ [PROFILE_KEY]: { ...demo, declarations: ["disqualification"] } }), LIVE, serverInit(), demo);
    expect(some.profile.declarations).toEqual(["disqualification"]);
  });
});

describe("visitorToggle", () => {
  it("files each bookmark under its notice's origin, whatever the page's mode", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A] });
    const cur = visitorWorkspace(store, FALLBACK, serverInit(["b01"]), demo);
    const added = visitorToggle(store, FALLBACK, cur, LIVE_B);
    expect(added).toMatchObject({ had: false, stored: true });
    expect(added.next.watchlist).toEqual([LIVE_A, "b01", LIVE_B]);
    const removed = visitorToggle(store, FALLBACK, added.next, "b01");
    expect(removed).toMatchObject({ had: true, stored: true });
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_A, LIVE_B], [WATCH_KEYS.demo]: [] });
    // Once live notices are back, the one saved meanwhile is still there.
    expect(visitorWorkspace(store, LIVE, serverInit(), demo).watchlist).toEqual([LIVE_A, LIVE_B]);
  });

  it("keeps the change for this visit when the browser refuses it", () => {
    const store = readOnly(memory());
    const out = visitorToggle(store, LIVE, serverInit(), LIVE_A);
    expect(out).toMatchObject({ had: false, stored: false });
    expect(out.next.watchlist).toEqual([LIVE_A]);
  });
});
