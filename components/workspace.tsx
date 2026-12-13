"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CompanySize, DirectProduction, LicenseHolding, Profile, WorkRecord } from "@/lib/domain/types";
import type { DataMode, SaveProfileResult } from "@/lib/data/source";
import { CREDIT_GRADES, DECLARATIONS, regionOf } from "@/lib/domain/match";
import { cleanDistrict } from "@/lib/domain/districts";
import { kstParts } from "@/lib/domain/format";
import { saveProfile as saveProfileAction, toggleWatch as toggleWatchAction } from "@/lib/data/actions";
import { useToast } from "./app-context";
import { WATCH_KEYS, isWatchKey, readVisitorWatchlist, writeVisitorWatch, type KeyValueStore, type WatchView } from "./watch-store";

// The viewer's workspace: their company profile and watched notices.
//
// - Signed in: the server's copy is the truth. The layout passes it in;
//   changes apply at once (optimistic) and are sent with the server actions
//   in lib/data/actions.ts. A failed save rolls back and shows the error.
// - Visitor: kept in this browser (localStorage), or for this visit only when
//   storage is blocked. The demo profile is never stored: until the visitor
//   saves their own, it comes from the server on every load so its dates stay
//   current. Watched ids are stored by the notice's origin, live or demo, not
//   by the page's mode (see watch-store.ts), so a live watchlist survives a
//   page that shows demo notices for a while. Stored data is normalized
//   before use, since it may come from an older version or be edited by hand.
//   visitorWorkspace and visitorToggle are the provider's steps for this,
//   kept pure so they are unit-tested over an in-memory store.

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
const ALL_KEYS = [PROFILE_KEY, WATCH_KEYS.live, WATCH_KEYS.demo];

/** window.localStorage, or a store that holds nothing when even reading it throws. */
function browserStore(): KeyValueStore {
  try {
    return window.localStorage;
  } catch {
    return {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage unavailable");
      },
      removeItem: () => undefined,
    };
  }
}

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
    district: cleanDistrict(region, v.district),
    licenses,
    directProduction,
    creditGrade: credit,
    records,
    interests: strs(v.interests),
    excludes: strs(v.excludes),
    amountMin: Math.max(0, num(v.amountMin, 0)),
    amountMax: Math.max(0, num(v.amountMax, 0)),
    // Not taken from the demo: a stored profile confirms only what its owner checked.
    declarations: DECLARATIONS.filter((d) => Array.isArray(v.declarations) && v.declarations.includes(d)),
  };
}

function readJson(store: KeyValueStore, key: string): unknown {
  try {
    const raw = store.getItem(key);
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

/** The list with `bidId` added, or taken out when it was there (`had`). */
function toggleId(list: readonly string[], bidId: string): { list: string[]; had: boolean } {
  const had = list.includes(bidId);
  return { list: had ? list.filter((x) => x !== bidId) : [...list, bidId], had };
}

/**
 * A visitor's workspace as this browser stored it: the saved profile (else the
 * demo profile) and the watched ids the page shows (see watch-store.ts), with
 * `cur`'s list standing in when nothing is stored.
 */
export function visitorWorkspace(store: KeyValueStore, view: WatchView, cur: WorkspaceInit, demoProfile: Profile): WorkspaceInit {
  const profile = normalizeProfile(readJson(store, PROFILE_KEY), demoProfile);
  const watchlist = readVisitorWatchlist(store, view, cur.watchlist);
  return { profile: profile ?? demoProfile, customized: profile !== null, watchlist: watchlist ?? cur.watchlist };
}

/**
 * A visitor's click on a notice's bookmark: the new workspace, whether it was
 * watched before, and whether the browser kept the change (false: for this
 * visit only).
 */
export function visitorToggle(
  store: KeyValueStore,
  view: WatchView,
  cur: WorkspaceInit,
  bidId: string,
): { next: WorkspaceInit; had: boolean; stored: boolean } {
  const { list, had } = toggleId(cur.watchlist, bidId);
  return { next: { ...cur, watchlist: list }, had, stored: writeVisitorWatch(store, view, list, bidId) };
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
  liveAvailable,
  children,
}: {
  init: WorkspaceInit;
  demoProfile: Profile;
  signedIn: boolean;
  mode: DataMode;
  /** Supabase is configured (see WatchView). */
  liveAvailable: boolean;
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
    const load = () => commit(visitorWorkspace(browserStore(), { mode, liveAvailable }, wsRef.current, demoRef.current));
    load();
    setStore(storageWorks() ? "browser" : "session");
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === PROFILE_KEY || isWatchKey(e.key)) load();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [signedIn, mode, liveAvailable, commit]);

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
      const announce = (had: boolean) => notify(had ? "관심 공고에서 뺐어요." : "관심 공고에 담았어요.");

      if (!signedIn) {
        const { next, had, stored } = visitorToggle(browserStore(), { mode, liveAvailable }, cur, bidId);
        commit(next);
        announce(had);
        if (!stored) setStore("session");
        return;
      }

      const { list, had } = toggleId(cur.watchlist, bidId);
      commit({ ...cur, watchlist: list });
      announce(had);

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
    [signedIn, mode, liveAvailable, commit, notify],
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
