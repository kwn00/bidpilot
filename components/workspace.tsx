"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CompanySize, DirectProduction, LicenseHolding, Profile, WorkRecord } from "@/lib/domain/types";
import type { DataMode, SaveProfileResult } from "@/lib/data/source";
import { CREDIT_GRADES, regionOf } from "@/lib/domain/match";
import { kstParts } from "@/lib/domain/format";
import { saveProfile as saveProfileAction, toggleWatch as toggleWatchAction } from "@/lib/data/actions";
import { useToast } from "./app-context";

// The viewer's workspace: their company profile and watched notices.
//
// - Signed in: the server's copy is the truth. The layout passes it in;
//   changes apply at once (optimistic) and are sent with the server actions
//   in lib/data/actions.ts. A failed save rolls back and shows the error.
// - Visitor: kept in this browser (localStorage), or for this visit only when
//   storage is blocked. The demo profile is never stored: until the visitor
//   saves their own, it comes from the server on every load so its dates stay
//   current. Stored data is normalized before use, since it may come from an
//   older version or be edited by hand.

export type StoreMode = "loading" | "account" | "browser" | "session";

export interface WorkspaceInit {
  profile: Profile;
  /** true once the viewer has saved their own profile. */
  customized: boolean;
  watchlist: string[];
}

interface WorkspaceValue extends WorkspaceInit {
  store: StoreMode;
  signedIn: boolean;
  demoProfile: Profile;
  isWatched: (bidId: string) => boolean;
  /** Toggles and announces the change ("관심 공고에 담았어요."). */
  toggleWatch: (bidId: string) => void;
  saveProfile: (profile: Profile) => Promise<SaveProfileResult>;
  /** Visitors: forget the saved profile and use the demo company again. */
  resetToDemo: () => void;
}

const PROFILE_KEY = "bidpilot.profile.v1";
const watchKey = (mode: DataMode) => `bidpilot.watchlist.${mode}.v1`;
const ALL_KEYS = [PROFILE_KEY, watchKey("demo"), watchKey("live")];

// ---- normalizing stored data ---------------------------------------------------

type Obj = { [k: string]: unknown };
const SIZES: readonly CompanySize[] = ["micro", "small", "medium", "large"];
const isObj = (x: unknown): x is Obj => Boolean(x) && typeof x === "object" && !Array.isArray(x);
const objs = (x: unknown): Obj[] => (Array.isArray(x) ? x.filter(isObj) : []);
const strs = (x: unknown): string[] =>
  Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === "string" && s.trim() !== ""))] : [];
const str = (x: unknown, fallback: string) => (typeof x === "string" ? x : fallback);
const num = (x: unknown, fallback: number) => {
  const n = typeof x === "number" ? x : typeof x === "string" ? Number(x) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

/** Any stored shape → a Profile that every component can render, or null. Missing fields take the demo values. */
export function normalizeProfile(v: unknown, demo: Profile): Profile | null {
  if (!isObj(v)) return null;
  const year = kstParts(new Date()).year;
  const seen = new Set<string>();
  const licenses: LicenseHolding[] = objs(v.licenses)
    .filter((o) => typeof o.code === "string" && o.code.trim() !== "")
    .map((o) => ({ code: String(o.code), name: str(o.name, String(o.code)) }))
    .filter((l) => (seen.has(`l:${l.code}`) ? false : (seen.add(`l:${l.code}`), true)));
  const directProduction: DirectProduction[] = objs(v.directProduction)
    .filter((o) => typeof o.product === "string" && o.product.trim() !== "")
    .map((o) => ({ product: String(o.product), validUntil: str(o.validUntil, "") }))
    .filter((d) => (seen.has(`d:${d.product}`) ? false : (seen.add(`d:${d.product}`), true)));
  const records: WorkRecord[] = objs(v.records).map((o, i) => {
    let id = str(o.id, "") || `r${i}`;
    if (seen.has(`r:${id}`)) id = `${id}-${i}`;
    seen.add(`r:${id}`);
    return {
      id,
      title: str(o.title, ""),
      agency: str(o.agency, ""),
      amount: Math.max(0, num(o.amount, 0)),
      year: Math.round(num(o.year, year)),
      keywords: strs(o.keywords),
    };
  });
  const size = SIZES.find((s) => s === v.size) ?? demo.size;
  const region = typeof v.region === "string" ? (v.region === "" ? "" : (regionOf(v.region) ?? demo.region)) : demo.region;
  const credit = typeof v.creditGrade === "string" && (v.creditGrade === "" || CREDIT_GRADES.includes(v.creditGrade)) ? v.creditGrade : demo.creditGrade;
  return {
    companyName: str(v.companyName, demo.companyName),
    bizNo: str(v.bizNo, demo.bizNo),
    size,
    region,
    licenses,
    directProduction,
    creditGrade: credit,
    records,
    interests: strs(v.interests),
    excludes: strs(v.excludes),
    amountMin: Math.max(0, num(v.amountMin, 0)),
    amountMax: Math.max(0, num(v.amountMax, 0)),
  };
}

export function normalizeWatchlist(v: unknown): string[] | null {
  return Array.isArray(v) ? strs(v) : null;
}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeKey(key: string): boolean {
  try {
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function storageWorks(): boolean {
  try {
    window.localStorage.setItem("bidpilot.probe", "1");
    window.localStorage.removeItem("bidpilot.probe");
    return true;
  } catch {
    return false;
  }
}

/** Forget everything this app stored in the browser (used by the error screen). */
export function clearStoredWorkspace(): void {
  for (const k of ALL_KEYS) removeKey(k);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Keep object identity for parts that did not change, so a watchlist change does not re-match every notice. */
function adopt(cur: WorkspaceInit, next: WorkspaceInit): WorkspaceInit {
  const profile = same(cur.profile, next.profile) ? cur.profile : next.profile;
  const watchlist = same(cur.watchlist, next.watchlist) ? cur.watchlist : next.watchlist;
  if (profile === cur.profile && watchlist === cur.watchlist && cur.customized === next.customized) return cur;
  return { profile, watchlist, customized: next.customized };
}

const SAVE_FAILED = "프로필을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
const WATCH_FAILED = "관심 공고를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";

// ---- provider --------------------------------------------------------------------

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

export function WorkspaceProvider({
  init,
  demoProfile,
  signedIn,
  mode,
  children,
}: {
  init: WorkspaceInit;
  demoProfile: Profile;
  signedIn: boolean;
  mode: DataMode;
  children: ReactNode;
}) {
  const notify = useToast();
  const [ws, setWs] = useState<WorkspaceInit>(init);
  const [store, setStore] = useState<StoreMode>(signedIn ? "account" : "loading");
  const wsRef = useRef(ws);
  const demoRef = useRef(demoProfile);
  const pending = useRef(0);
  const profileSeq = useRef(0);
  const watchSeq = useRef(new Map<string, number>());

  const commit = useCallback((next: WorkspaceInit) => {
    const adopted = adopt(wsRef.current, next);
    wsRef.current = adopted;
    setWs(adopted);
  }, []);

  useEffect(() => {
    demoRef.current = demoProfile;
  }, [demoProfile]);

  // Visitors: read this browser's copy after hydration (the server cannot see
  // it), and follow changes made in other tabs.
  useEffect(() => {
    if (signedIn) return;
    const load = () => {
      const cur = wsRef.current;
      const profile = normalizeProfile(readJson(PROFILE_KEY), demoRef.current);
      const watchlist = normalizeWatchlist(readJson(watchKey(mode)));
      commit({
        profile: profile ?? demoRef.current,
        customized: profile !== null,
        watchlist: watchlist ?? cur.watchlist,
      });
    };
    load();
    setStore(storageWorks() ? "browser" : "session");
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === PROFILE_KEY || e.key === watchKey(mode)) load();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [signedIn, mode, commit]);

  // Signed in: adopt the server's copy when the layout re-renders with a new
  // one (after revalidation), unless a change of ours is still in flight.
  const initJson = JSON.stringify(init);
  useEffect(() => {
    if (!signedIn || pending.current > 0) return;
    commit(JSON.parse(initJson) as WorkspaceInit);
  }, [signedIn, initJson, commit]);

  const toggleWatch = useCallback(
    (bidId: string) => {
      const cur = wsRef.current;
      const had = cur.watchlist.includes(bidId);
      const list = had ? cur.watchlist.filter((x) => x !== bidId) : [...cur.watchlist, bidId];
      commit({ ...cur, watchlist: list });
      notify(had ? "관심 공고에서 뺐어요." : "관심 공고에 담았어요.");

      if (!signedIn) {
        if (!writeJson(watchKey(mode), list)) setStore("session");
        return;
      }

      // Only the latest click on a notice decides what the list shows.
      const seq = (watchSeq.current.get(bidId) ?? 0) + 1;
      watchSeq.current.set(bidId, seq);
      const settle = (watching: boolean) => {
        if (watchSeq.current.get(bidId) !== seq) return;
        const now = wsRef.current;
        if (now.watchlist.includes(bidId) === watching) return;
        commit({
          ...now,
          watchlist: watching ? [...now.watchlist, bidId] : now.watchlist.filter((x) => x !== bidId),
        });
      };
      pending.current += 1;
      toggleWatchAction(bidId)
        .then(
          (r) => {
            if (r.ok) {
              settle(r.watching);
            } else {
              settle(had);
              notify(r.error);
            }
          },
          () => {
            settle(had);
            notify(WATCH_FAILED);
          },
        )
        .finally(() => {
          pending.current -= 1;
        });
    },
    [signedIn, mode, commit, notify],
  );

  const saveProfile = useCallback(
    async (profile: Profile): Promise<SaveProfileResult> => {
      const before = wsRef.current;
      commit({ ...before, profile, customized: true });

      if (!signedIn) {
        setStore(writeJson(PROFILE_KEY, profile) ? "browser" : "session");
        return { ok: true };
      }

      const seq = ++profileSeq.current;
      const rollback = () => {
        if (profileSeq.current === seq) commit({ ...wsRef.current, profile: before.profile, customized: before.customized });
      };
      pending.current += 1;
      try {
        const r = await saveProfileAction(profile);
        if (!r.ok) rollback();
        return r;
      } catch {
        rollback();
        return { ok: false, error: SAVE_FAILED };
      } finally {
        pending.current -= 1;
      }
    },
    [signedIn, commit],
  );

  const resetToDemo = useCallback(() => {
    if (signedIn) return;
    commit({ ...wsRef.current, profile: demoRef.current, customized: false });
    removeKey(PROFILE_KEY);
  }, [signedIn, commit]);

  const value = useMemo<WorkspaceValue>(
    () => ({
      ...ws,
      store,
      signedIn,
      demoProfile,
      isWatched: (id) => ws.watchlist.includes(id),
      toggleWatch,
      saveProfile,
      resetToDemo,
    }),
    [ws, store, signedIn, demoProfile, toggleWatch, saveProfile, resetToDemo],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceValue {
  const v = useContext(WorkspaceContext);
  if (!v) throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return v;
}
