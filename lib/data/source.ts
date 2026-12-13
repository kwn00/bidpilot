// The one interface every page reads data through. Two implementations:
// lib/data/demo.ts (fictional data, no configuration needed) and
// lib/data/supabase.ts (live 나라장터 data collected into Supabase).
// Pick one with getDataSource() from lib/data/index.ts.

import type { Bid, Prespec, Profile } from "../domain/types";

/** Where the notices on screen come from. Accounts can be live while notices are demo (see index.ts). */
export type DataMode = "live" | "demo";

export interface Viewer {
  userId: string | null;
  email: string | null;
}

/** What listBids() returns. */
export interface BidList {
  bids: Bid[];
  /**
   * More open notices exist than `bids` holds. The ones left out close later
   * than every listed one, so a page can say so plainly.
   */
  truncated: boolean;
}

/**
 * A watched notice as it stands now.
 * - `open`: the saved 차수 is the latest one and has not closed
 * - `closed`: the saved 차수 is the latest one and its deadline has passed
 * - `cancelled`: the latest 차수 of the 공고번호 is a 취소공고
 * - `superseded`: a later 차수 (변경공고) replaced the saved one; see `current`
 * - `missing`: no notice with this id (e.g. a demo id while live data shows)
 */
export type WatchState = "open" | "closed" | "cancelled" | "superseded" | "missing";

export interface WatchedBid {
  /** The id the viewer saved. */
  id: string;
  state: WatchState;
  /** The saved 차수, trimmed like listBids() rows; null when `missing`. */
  bid: Bid | null;
  /** `superseded` only: the latest 차수 of the same 공고번호. */
  current?: { id: string; ord: string; closeAt: string };
}

export interface DataSource {
  /** Where the notices come from (shown as 실데이터 / 가상 데이터). */
  mode: DataMode;
  /**
   * Open notices, one per 공고번호 (its latest 차수): closeAt >= now, cancelled
   * notices left out, closing soonest first (then by id), at most LIST_LIMIT,
   * with `truncated`
   * set when more exist. Notices that already closed take no slot: no list
   * shows them (a watched one is read with getWatchedBids()).
   *
   * Rows are trimmed for lists and the in-browser eligibility match (see
   * listBid in open-bids.ts): summary, scope, attachments, price details,
   * competition other than the incumbent, and requirement quotes other than
   * 업종 are empty. Read the whole notice with getBid().
   */
  listBids(): Promise<BidList>;
  /**
   * Whether listBids() would list at least one notice, answered from a
   * one-row query (getDataSource() asks this on every request to choose the
   * mode, so it must stay cheap; before 0004 is applied, Supabase answers it
   * from a few small reads). Throws when the store cannot be read.
   */
  hasOpenBids(): Promise<boolean>;
  /** Any notice by id, open or closed, in full; null when unknown. Throws when the store cannot be read. */
  getBid(id: string): Promise<Bid | null>;
  /** Pre-specs still relevant to the lists. Never throws: a read failure is logged and gives []. */
  listPrespecs(): Promise<Prespec[]>;
  /**
   * The given watched ids as they stand now, in the given order (duplicates
   * and malformed ids dropped). Reads each saved row directly, so a notice
   * that closed, was cancelled, got a new 차수 or fell outside listBids()
   * still shows. Throws when the store cannot be read.
   */
  getWatchedBids(ids: readonly string[]): Promise<WatchedBid[]>;
  /** The signed-in user, or nulls for a visitor. */
  getViewer(): Promise<Viewer>;
  /** The viewer's saved profile, else the demo profile with `customized: false`. */
  getProfile(): Promise<{ profile: Profile; customized: boolean }>;
  /** Bid ids the viewer watches (server-side; a visitor's list lives in their browser). */
  getWatchlist(): Promise<string[]>;
  /** When the collector last finished successfully (ISO), or null. */
  lastCollectedAt(): Promise<string | null>;
}

/** Result of the saveProfile server action (lib/data/actions.ts). */
export type SaveProfileResult = { ok: true } | { ok: false; error: string };

/** Result of the toggleWatch server action (lib/data/actions.ts). */
export type ToggleWatchResult = { ok: true; watching: boolean } | { ok: false; error: string };

/** Result of the loadWatchedBids server action (lib/data/actions.ts). */
export type LoadWatchedResult = { ok: true; items: WatchedBid[] } | { ok: false; error: string };

/**
 * How many open notices listBids() returns at most. 나라장터 had about 1,500
 * open SW notices at once in December 2026, and the earlier limit of 1,000 left
 * the ones closing latest (the ones with the most time to prepare) out of the
 * feed, its counts and the briefing; this leaves room above that.
 * A trimmed notice with read attachments serializes to about 1.3 KB of JSON
 * (1.7 KB at most), so 1,500 notices put about 2 MB of data on the page
 * (3.3 MB at the limit) before compression.
 *
 * Supabase's Data API also caps every response at its "Max rows" setting
 * (1,000 by default), so listBids() reads the list in pages of 1,000 and asks
 * for an exact count alongside the first one; a list cut by the limit is
 * reported as `truncated`.
 */
export const LIST_LIMIT = 2500;

/**
 * How long after closing a row still counts as a candidate: the pre-0004 list
 * query reads 차수 closing this recently so it can tell which 차수 is the
 * latest (bids_current does the same in SQL), and listPrespecs() keeps
 * pre-specs whose comment period ended this recently (사전규격 shows them as
 * 본공고 대기). Closed notices are never listed.
 */
export const CLOSED_GRACE_MS = 86_400_000;

/** getWatchedBids() and the loadWatchedBids action look up at most this many ids per call. */
export const WATCH_LOOKUP_MAX = 500;
