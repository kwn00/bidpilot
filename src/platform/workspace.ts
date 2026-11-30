import { useCallback, useEffect, useRef, useState } from "react";
import type { Profile } from "../engine/types";
import { DEMO_PROFILE } from "../data/demo";
import { loadCapability, type Db, type DocRef, type UserCap } from "./claude";

// The viewer's workspace: their company profile and starred notices.
// Saved to the viewer's private subtree in the artifact's database when the
// viewer is signed in and allowed to write there; otherwise to this browser
// (a convenience copy); otherwise kept for this visit only.
// The demo profile is never stored: until the viewer saves their own, it is
// rebuilt from source on every load so its relative dates stay current.

export interface Workspace {
  profile: Profile;
  watchlist: string[];
  /** true once the viewer has saved their own profile. */
  customized: boolean;
}

export type StoreMode = "loading" | "account" | "browser" | "session";

const LOCAL_KEY = "bidpilot.workspace.v1";
const DEFAULT_WATCH = ["b01", "b03"];
const DEFAULT_WS: Workspace = { profile: DEMO_PROFILE, watchlist: DEFAULT_WATCH, customized: false };

const arr = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);

/** Accepts any stored shape; returns a safe Workspace or null. */
export function normalize(v: unknown): Workspace | null {
  const w = v as { profile?: unknown; watchlist?: unknown; customized?: unknown } | null;
  if (!w || typeof w !== "object") return null;
  const watchlist = arr<unknown>(w.watchlist).filter((x): x is string => typeof x === "string");
  if (!w.customized || !w.profile || typeof w.profile !== "object") {
    return { profile: DEMO_PROFILE, watchlist, customized: false };
  }
  const p = w.profile as Partial<Profile>;
  return {
    customized: true,
    watchlist,
    profile: {
      ...DEMO_PROFILE,
      ...p,
      companyName: typeof p.companyName === "string" ? p.companyName : DEMO_PROFILE.companyName,
      licenses: arr(p.licenses),
      directProduction: arr(p.directProduction),
      records: arr(p.records),
      interests: arr<string>(p.interests).filter((x) => typeof x === "string"),
      excludes: arr<string>(p.excludes).filter((x) => typeof x === "string"),
      amountMin: Number(p.amountMin) || 0,
      amountMax: Number(p.amountMax) || 0,
    },
  };
}

/** What gets written: the demo profile is left out. */
function toStored(ws: Workspace): { [k: string]: unknown } {
  return ws.customized ? { ...ws } : { watchlist: ws.watchlist, customized: false };
}

function readLocal(): Workspace | null {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? normalize(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocal(ws: Workspace): boolean {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(toStored(ws)));
    return true;
  } catch {
    return false;
  }
}

function localWorks(): boolean {
  try {
    localStorage.setItem("bidpilot.probe", "1");
    localStorage.removeItem("bidpilot.probe");
    return true;
  } catch {
    return false;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function useWorkspace() {
  const [ws, setWs] = useState<Workspace>(() => readLocal() ?? DEFAULT_WS);
  const [mode, setMode] = useState<StoreMode>("loading");
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const refRef = useRef<DocRef | null>(null);
  const writing = useRef<Promise<void>>(Promise.resolve());

  // Replace state but keep object identity for parts that did not change,
  // so a watchlist-only update does not look like a new profile.
  const adopt = useCallback((next: Workspace) => {
    setWs((prev) => (same(prev.profile, next.profile) ? { ...next, profile: prev.profile } : next));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;
    const fallback = () => (localWorks() ? "browser" : "session");
    const timer = window.setTimeout(() => {
      if (!cancelled) setMode((m) => (m === "loading" ? fallback() : m));
    }, 10_000);

    (async () => {
      const [db, user] = await Promise.all([loadCapability<Db>("db"), loadCapability<UserCap>("user")]);
      const id = user ? await user.id().catch(() => null) : null;
      if (cancelled) return;
      if (!db || !id) {
        window.clearTimeout(timer);
        setMode(fallback());
        return;
      }
      const ref = db.doc(`data/users/${id}/workspace`);
      refRef.current = ref;
      unsub = ref.onSnapshot(
        (snap) => {
          if (cancelled) return;
          if (!snap.metadata.fromCache) window.clearTimeout(timer);
          const data = snap.exists ? normalize(snap.data()) : null;
          if (data) adopt(data);
          setMode("account");
        },
        () => {
          window.clearTimeout(timer);
          refRef.current = null;
          setMode(fallback());
        },
      );
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unsub?.();
    };
  }, [adopt]);

  const save = useCallback((next: Workspace) => {
    wsRef.current = next;
    setWs(next);
    const ref = refRef.current;
    if (ref) {
      // One write at a time per document.
      writing.current = writing.current
        .then(() => ref.set(toStored(next)))
        .catch(() => {
          refRef.current = null;
          setMode(writeLocal(next) ? "browser" : "session");
        });
      return;
    }
    setMode(writeLocal(next) ? "browser" : "session");
  }, []);

  const toggleWatch = useCallback(
    (bidId: string) => {
      const cur = wsRef.current;
      const has = cur.watchlist.includes(bidId);
      save({ ...cur, watchlist: has ? cur.watchlist.filter((x) => x !== bidId) : [...cur.watchlist, bidId] });
      return !has;
    },
    [save],
  );

  const resetDemo = useCallback(() => save({ ...wsRef.current, profile: DEMO_PROFILE, customized: false }), [save]);

  return { ws, mode, save, toggleWatch, resetDemo };
}
