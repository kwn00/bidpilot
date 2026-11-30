import type { DataMode } from "@/lib/data/source";
import { hasDemoBidIdShape } from "@/lib/domain/ids";

// Where a visitor's watchlist lives in the browser. Ids are kept by where the
// notice comes from, not by the page's mode: live 나라장터 ids under one key,
// fictional demo ids under the other. A page in live mode shows the live ids
// only, so demo notices never mix into a real watchlist. A page in demo mode
// shows the demo ids, and the live ones too while Supabase is configured
// (live notices are then only briefly unavailable, and Supabase still
// resolves a saved live id); without Supabase a live id could only show as
// 찾을 수 없음, so it stays stored but hidden. Signed-in viewers keep their
// list on the server.
//
// The keys are the ones earlier versions used per page mode, so nothing is
// lost; an id filed under the wrong key then (a live notice saved while the
// demo notices showed) is moved to its own key the next time the list loads.
//
// Pure functions over a Storage-like object, so they are unit-tested; every
// access is wrapped, since storage can be blocked or full.

export type WatchOrigin = "live" | "demo";

export const WATCH_KEYS: { readonly [K in WatchOrigin]: string } = {
  live: "bidpilot.watchlist.live.v1",
  demo: "bidpilot.watchlist.demo.v1",
};

const ORIGINS: readonly WatchOrigin[] = ["live", "demo"];

/** The part of Storage these helpers use (window.localStorage in the app). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function watchOrigin(id: string): WatchOrigin {
  return hasDemoBidIdShape(id) ? "demo" : "live";
}

/** What decides which stored ids a page lists. */
export interface WatchView {
  /** Where the page's notices come from. */
  mode: DataMode;
  /** Supabase is configured, so a saved live id can be looked up even while the notices are demo. */
  liveAvailable: boolean;
}

/** Which ids a page lists. */
export function shownOrigins(view: WatchView): readonly WatchOrigin[] {
  if (view.mode === "live") return ["live"];
  return view.liveAvailable ? ORIGINS : ["demo"];
}

export function isWatchKey(key: string | null): boolean {
  return key !== null && ORIGINS.some((o) => WATCH_KEYS[o] === key);
}

/** A stored value → the ids in it (strings only, no blanks or duplicates), or null when it is not a list. */
export function normalizeWatchlist(v: unknown): string[] | null {
  return Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string" && s.trim() !== ""))] : null;
}

function read(store: KeyValueStore, key: string): string[] | null {
  try {
    const raw = store.getItem(key);
    return raw ? normalizeWatchlist(JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function write(store: KeyValueStore, key: string, value: string[]): boolean {
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * Both stored lists, each holding only ids of its own origin. Ids found under
 * the other key are moved (and the keys rewritten) so later reads agree.
 * An origin with nothing stored yet is null.
 */
export function readStoredWatch(store: KeyValueStore): { [K in WatchOrigin]: string[] | null } {
  const stored = { live: read(store, WATCH_KEYS.live), demo: read(store, WATCH_KEYS.demo) };
  const misfiled = ORIGINS.some((o) => stored[o]?.some((id) => watchOrigin(id) !== o));
  if (!misfiled) return stored;
  const out = { live: null, demo: null } as { [K in WatchOrigin]: string[] | null };
  for (const o of ORIGINS) {
    // This key's own ids first, in their order, then the ones moved here.
    const other = ORIGINS.find((x) => x !== o)!;
    const own = [...new Set([...(stored[o] ?? []), ...(stored[other] ?? [])].filter((id) => watchOrigin(id) === o))];
    if (stored[o] !== null || own.length > 0) {
      out[o] = own;
      write(store, WATCH_KEYS[o], own);
    }
  }
  return out;
}

/**
 * The visitor's watchlist for a page, or null when nothing is stored for any
 * origin it shows. `fallback` (the list the server sent, e.g. the demo
 * default) stands in for an origin with nothing stored.
 */
export function readVisitorWatchlist(store: KeyValueStore, view: WatchView, fallback: readonly string[]): string[] | null {
  const stored = readStoredWatch(store);
  const origins = shownOrigins(view);
  if (origins.every((o) => stored[o] === null)) return null;
  return [...new Set(origins.flatMap((o) => stored[o] ?? fallback.filter((id) => watchOrigin(id) === o)))];
}

/**
 * Saves the visitor's list after `toggled` was added or removed. `list` is
 * what the page shows now; only the toggled id's origin is rewritten. When
 * the page does not show that origin, the stored list of that origin is
 * updated in place rather than replaced. False when storage refused.
 */
export function writeVisitorWatch(store: KeyValueStore, view: WatchView, list: readonly string[], toggled: string): boolean {
  const origin = watchOrigin(toggled);
  const watching = list.includes(toggled);
  let next: string[];
  if (shownOrigins(view).includes(origin)) {
    next = list.filter((id) => watchOrigin(id) === origin);
  } else {
    const stored = readStoredWatch(store)[origin] ?? [];
    next = watching ? [...new Set([...stored, toggled])] : stored.filter((id) => id !== toggled);
  }
  return write(store, WATCH_KEYS[origin], next);
}
