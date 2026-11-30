// The one interface every page reads data through. Two implementations:
// lib/data/demo.ts (fictional data, no configuration needed) and
// lib/data/supabase.ts (live 나라장터 data collected into Supabase).
// Pick one with getDataSource() from lib/data/index.ts.

import type { Bid, Prespec, Profile } from "../domain/types";

export type DataMode = "live" | "demo";

export interface Viewer {
  userId: string | null;
  email: string | null;
}

export interface DataSource {
  mode: DataMode;
  /**
   * Open notices: closeAt >= now - 1 day, cancelled notices left out,
   * newest posted first, at most 300.
   */
  listBids(): Promise<Bid[]>;
  /** Any notice by id, open or closed; null when unknown. */
  getBid(id: string): Promise<Bid | null>;
  listPrespecs(): Promise<Prespec[]>;
  /** The signed-in user, or nulls for a visitor. */
  getViewer(): Promise<Viewer>;
  /** The viewer's saved profile, else the demo profile with `customized: false`. */
  getProfile(): Promise<{ profile: Profile; customized: boolean }>;
  /** Bid ids the viewer watches. */
  getWatchlist(): Promise<string[]>;
  /** When the collector last finished successfully (ISO), or null. */
  lastCollectedAt(): Promise<string | null>;
}

/** Result of the saveProfile server action (lib/data/actions.ts). */
export type SaveProfileResult = { ok: true } | { ok: false; error: string };

/** Result of the toggleWatch server action (lib/data/actions.ts). */
export type ToggleWatchResult = { ok: true; watching: boolean } | { ok: false; error: string };

/** How many open notices listBids() returns at most. */
export const LIST_LIMIT = 300;

/** listBids() keeps notices that closed less than this long ago. */
export const CLOSED_GRACE_MS = 86_400_000;
