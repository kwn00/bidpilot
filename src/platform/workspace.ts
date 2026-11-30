import { useCallback, useEffect, useRef, useState } from "react";
import type { Profile } from "../engine/types";
import { DEMO_PROFILE } from "../data/demo";
import { loadCapability, type Db, type DocRef, type UserCap } from "./claude";

// The viewer's workspace: their company profile and starred notices.
// Saved to the viewer's private subtree in the artifact's database when the
// viewer is signed in and allowed to write there; otherwise to this browser
// (a convenience copy); otherwise kept for this visit only.

export interface Workspace {
  profile: Profile;
  watchlist: string[];
  /** true once the viewer has saved their own profile. */
  customized: boolean;
}

export type StoreMode = "loading" | "account" | "browser" | "session";

const LOCAL_KEY = "bidpilot.workspace.v1";

const DEFAULT_WS: Workspace = { profile: DEMO_PROFILE, watchlist: ["b01", "b03"], customized: false };

function readLocal(): Workspace | null {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? (JSON.parse(raw) as Workspace) : null;
  } catch {
    return null;
  }
}

function writeLocal(ws: Workspace): boolean {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(ws));
    return true;
  } catch {
    return false;
  }
}

function isWorkspace(v: unknown): v is Workspace {
  const w = v as Workspace;
  return !!w && typeof w === "object" && !!w.profile && Array.isArray(w.watchlist);
}

export function useWorkspace() {
  const [ws, setWs] = useState<Workspace>(() => readLocal() ?? DEFAULT_WS);
  const [mode, setMode] = useState<StoreMode>("loading");
  const refRef = useRef<DocRef | null>(null);
  const writing = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      if (!cancelled) setMode((m) => (m === "loading" ? (readLocal() ? "browser" : "session") : m));
    }, 10_000);

    (async () => {
      const [db, user] = await Promise.all([loadCapability<Db>("db"), loadCapability<UserCap>("user")]);
      const id = user ? await user.id().catch(() => null) : null;
      if (cancelled) return;
      if (!db || !id) {
        window.clearTimeout(timer);
        setMode(writeLocal(readLocal() ?? DEFAULT_WS) ? "browser" : "session");
        return;
      }
      const ref = db.doc(`data/users/${id}/workspace`);
      refRef.current = ref;
      unsub = ref.onSnapshot(
        (snap) => {
          if (cancelled) return;
          if (!snap.metadata.fromCache) window.clearTimeout(timer);
          const data = snap.data();
          if (snap.exists && isWorkspace(data)) setWs(data);
          setMode("account");
        },
        () => {
          window.clearTimeout(timer);
          refRef.current = null;
          setMode(readLocal() ? "browser" : "session");
        },
      );
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unsub?.();
    };
  }, []);

  const save = useCallback((next: Workspace) => {
    setWs(next);
    const ref = refRef.current;
    if (ref) {
      // One write at a time per document.
      writing.current = writing.current
        .then(() => ref.set(next as unknown as { [k: string]: unknown }))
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
      const has = ws.watchlist.includes(bidId);
      save({ ...ws, watchlist: has ? ws.watchlist.filter((x) => x !== bidId) : [...ws.watchlist, bidId] });
    },
    [ws, save],
  );

  const resetDemo = useCallback(() => save({ ...DEFAULT_WS }), [save]);

  return { ws, mode, save, toggleWatch, resetDemo };
}
