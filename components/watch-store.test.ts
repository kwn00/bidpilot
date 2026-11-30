import { describe, expect, it } from "vitest";
import {
  WATCH_KEYS,
  isWatchKey,
  readStoredWatch,
  readVisitorWatchlist,
  shownOrigins,
  watchOrigin,
  writeVisitorWatch,
  type KeyValueStore,
  type WatchView,
} from "./watch-store";

// A visitor's watchlist in the browser, kept by each notice's origin (live or
// demo) rather than by the page's mode.

const LIVE_A = "R26BK00000001-000";
const LIVE_B = "R26BK00000002-001";

/** Live notices on screen. */
const LIVE: WatchView = { mode: "live", liveAvailable: true };
/** Demo notices on screen while Supabase is configured (live notices briefly unavailable). */
const FALLBACK: WatchView = { mode: "demo", liveAvailable: true };
/** Demo notices only: Supabase is not configured. */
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

const blocked: KeyValueStore = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => undefined,
};

describe("watchOrigin", () => {
  it("tells demo ids from collected ones without the demo data set", () => {
    expect(watchOrigin("b01")).toBe("demo");
    expect(watchOrigin(LIVE_A)).toBe("live");
    expect(isWatchKey(WATCH_KEYS.live)).toBe(true);
    expect(isWatchKey("bidpilot.profile.v1")).toBe(false);
    expect(isWatchKey(null)).toBe(false);
  });
});

describe("readVisitorWatchlist", () => {
  it("keeps a live watchlist while the pages show demo notices", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A, LIVE_B] });
    expect(readVisitorWatchlist(store, LIVE, [])).toEqual([LIVE_A, LIVE_B]);
    // Before: the demo key was read in demo mode, and the list looked empty.
    expect(readVisitorWatchlist(store, FALLBACK, [])).toEqual([LIVE_A, LIVE_B]);
  });

  it("shows demo ids in demo mode only", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b03"] });
    expect(readVisitorWatchlist(store, FALLBACK, [])).toEqual([LIVE_A, "b03"]);
    expect(readVisitorWatchlist(store, LIVE, [])).toEqual([LIVE_A]);
  });

  it("is null when nothing is stored for the origins shown, and uses the server's list for an origin never stored", () => {
    expect(readVisitorWatchlist(memory(), FALLBACK, ["b01", "b03"])).toBeNull();
    expect(readVisitorWatchlist(memory({ [WATCH_KEYS.demo]: ["b01"] }), LIVE, [])).toBeNull();
    expect(readVisitorWatchlist(memory({ [WATCH_KEYS.live]: [LIVE_A] }), FALLBACK, ["b01", "b03"])).toEqual([LIVE_A, "b01", "b03"]);
    // A list the visitor emptied stays empty.
    expect(readVisitorWatchlist(memory({ [WATCH_KEYS.demo]: [] }), FALLBACK, ["b01", "b03"])).toEqual([]);
  });

  it("moves ids an earlier version filed under the page's mode to their own key", () => {
    // A live notice saved while the demo notices showed went to the demo key.
    const store = memory({ [WATCH_KEYS.demo]: ["b01", LIVE_A], [WATCH_KEYS.live]: [LIVE_B, "b02"] });
    expect(readVisitorWatchlist(store, LIVE, [])).toEqual([LIVE_B, LIVE_A]);
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_B, LIVE_A], [WATCH_KEYS.demo]: ["b01", "b02"] });
    // Only when something was misfiled.
    const clean = memory({ [WATCH_KEYS.demo]: ["b01"] });
    readStoredWatch(clean);
    expect(clean.dump()).toEqual({ [WATCH_KEYS.demo]: ["b01"] });
  });

  it("hides stored live ids when Supabase is not configured, without dropping them", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b03"] });
    expect(shownOrigins(DEMO_ONLY)).toEqual(["demo"]);
    // Without Supabase a live id could only show as 찾을 수 없음.
    expect(readVisitorWatchlist(store, DEMO_ONLY, [])).toEqual(["b03"]);
    expect(readVisitorWatchlist(memory({ [WATCH_KEYS.live]: [LIVE_A] }), DEMO_ONLY, ["b01"])).toBeNull();
    writeVisitorWatch(store, DEMO_ONLY, ["b03", "b05"], "b05");
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b03", "b05"] });
    // Once Supabase is back, the live list is still there.
    expect(readVisitorWatchlist(store, FALLBACK, [])).toEqual([LIVE_A, "b03", "b05"]);
  });

  it("ignores unreadable or hand-edited values", () => {
    const store = memory({ [WATCH_KEYS.live]: "{oops", [WATCH_KEYS.demo]: ["b01", 3, "", "b01"] });
    expect(readVisitorWatchlist(store, FALLBACK, [])).toEqual(["b01"]);
    expect(readVisitorWatchlist(blocked, FALLBACK, ["b01"])).toBeNull();
  });
});

describe("writeVisitorWatch", () => {
  it("writes each id under its own origin, whatever the page's mode", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b01"] });
    // Demo mode shows both; saving a live notice there keeps it live.
    expect(writeVisitorWatch(store, FALLBACK, [LIVE_A, "b01", LIVE_B], LIVE_B)).toBe(true);
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_A, LIVE_B], [WATCH_KEYS.demo]: ["b01"] });
    expect(writeVisitorWatch(store, FALLBACK, [LIVE_A, LIVE_B], "b01")).toBe(true);
    expect(store.dump()).toEqual({ [WATCH_KEYS.live]: [LIVE_A, LIVE_B], [WATCH_KEYS.demo]: [] });
    expect(readVisitorWatchlist(store, LIVE, [])).toEqual([LIVE_A, LIVE_B]);
  });

  it("updates an origin the page does not show in place, without dropping what is stored", () => {
    const store = memory({ [WATCH_KEYS.live]: [LIVE_A], [WATCH_KEYS.demo]: ["b01", "b03"] });
    writeVisitorWatch(store, LIVE, [LIVE_A, "b05"], "b05");
    expect(store.dump()[WATCH_KEYS.demo]).toEqual(["b01", "b03", "b05"]);
    writeVisitorWatch(store, LIVE, [LIVE_A], "b01");
    expect(store.dump()[WATCH_KEYS.demo]).toEqual(["b03", "b05"]);
  });

  it("reports storage that refuses the write", () => {
    expect(writeVisitorWatch(blocked, LIVE, [LIVE_A], LIVE_A)).toBe(false);
  });
});
