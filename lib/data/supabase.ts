import "server-only";
import { isAuthSessionMissingError, type User } from "@supabase/supabase-js";
import { bidFromRow, prespecFromRow, profileFromJson } from "../db/mappers";
import type { BidRow, Json, PrespecRow } from "../db/types";
import { isBidId } from "../domain/ids";
import { demoProfile } from "../demo";
import { createPublicClient } from "../supabase/public";
import { createClient, type ServerClient } from "../supabase/server";
import { sharedFeed } from "./feed-cache";
import { latestByNo, listBid, openBids, resolveWatched, uniqueIds, type LatestOrd } from "./open-bids";
import { CLOSED_GRACE_MS, LIST_LIMIT, WATCH_LOOKUP_MAX, type DataSource, type Viewer } from "./source";

// Live data from Supabase, read with the request-bound client (publishable key
// + the viewer's session), so row level security decides what each query can
// see: notices and pre-specs for everyone, profile and watchlist rows only for
// their owner. No secret key is used on this path.
// The open notice list is the exception: it is the same for everyone, so it is
// read as `anon` (no session) and shared between requests (lib/data/feed-cache.ts).
//
// Query errors throw with the PostgREST message (never a key or token);
// lib/data/index.ts, app/layout.tsx and the pages catch them and fall back.
// listPrespecs() is the exception: it logs and returns [].
// lastCollectedAt() reads only last_collected_at(), which counts 'ok' runs;
// nothing here reads collection_runs.status ('warning' is not a success).

// Columns the mappers read for a full notice. `raw` (the whole OpenAPI item)
// stays in the database: it can be large. Only its small swReasons list is read,
// as `sw_reasons` (why the notice counts as SW work, lib/domain/sw-basis.ts).
// `extraction_meta` is read for the detail page only (which attachments were
// read, and why not).
const SW_REASONS = "sw_reasons:raw->swReasons" as const;
const BID_COLUMNS =
  `id,bid_no,bid_ord,title,agency,demand_agency,work_type,contract_method,award_method,method,est_price,budget,base_price,lower_rate,tech_ratio,price_ratio,local_gov,posted_at,question_at,close_at,open_at,notice_kind,changed_at,change_reason,urgent,notice_url,attachments,keywords,summary,scope,requirements,requirements_status,competition,extraction_meta,collected_at,${SW_REASONS}` as const;
// What list cards, filters and the in-browser eligibility match read (see listBid).
const LIST_COLUMNS =
  `id,bid_no,bid_ord,title,agency,demand_agency,work_type,contract_method,method,est_price,local_gov,posted_at,close_at,open_at,notice_kind,changed_at,urgent,keywords,requirements,requirements_status,competition,collected_at,${SW_REASONS}` as const;
// Enough to tell which 차수 of a 공고번호 is the newest and whether it is a 취소공고.
const ORD_COLUMNS = "id,bid_no,bid_ord,notice_kind,close_at,open_at,collected_at";
const PRESPEC_COLUMNS = "id,title,agency,est_price,posted_at,opinion_close_at,linked_bid_ids,spec_urls,keywords,collected_at";

type UnreadBidColumns = "is_sw" | "raw" | "updated_at";
type ListColumns =
  | "id" | "bid_no" | "bid_ord" | "title" | "agency" | "demand_agency" | "work_type" | "contract_method" | "method"
  | "est_price" | "local_gov" | "posted_at" | "close_at" | "open_at" | "notice_kind" | "changed_at" | "urgent"
  | "keywords" | "requirements" | "requirements_status" | "competition" | "collected_at";
type OrdRow = Pick<BidRow, "id" | "bid_no" | "bid_ord" | "notice_kind" | "close_at" | "open_at" | "collected_at">;
type UnreadPrespecColumns = "is_sw" | "raw";

// bidFromRow / prespecFromRow take a full row; these fill the columns not selected.
const UNREAD_BID: Pick<BidRow, UnreadBidColumns> = { is_sw: true, raw: {}, updated_at: "" };
const UNREAD_LIST: Omit<BidRow, ListColumns> = {
  ...UNREAD_BID,
  extraction_meta: null,
  award_method: null,
  budget: null,
  base_price: null,
  lower_rate: null,
  tech_ratio: null,
  price_ratio: null,
  question_at: null,
  change_reason: null,
  notice_url: null,
  attachments: [],
  summary: null,
  scope: [],
};
const UNREAD_PRESPEC: Pick<PrespecRow, UnreadPrespecColumns> = { is_sw: true, raw: {} };

/** The `sw_reasons` alias of raw->swReasons; the mappers read it back from `raw`. */
type SwReasons = { sw_reasons?: Json };
const toBid = ({ sw_reasons, ...row }: Omit<BidRow, UnreadBidColumns> & SwReasons) =>
  bidFromRow({ ...row, ...UNREAD_BID, raw: { swReasons: sw_reasons ?? null } });
const toListBid = ({ sw_reasons, ...row }: Pick<BidRow, ListColumns> & SwReasons) =>
  listBid(bidFromRow({ ...UNREAD_LIST, ...row, raw: { swReasons: sw_reasons ?? null } }));
const toPrespec = (row: Omit<PrespecRow, UnreadPrespecColumns>) => prespecFromRow({ ...row, ...UNREAD_PRESPEC });
const toOrd = (row: OrdRow): LatestOrd => ({
  id: row.id,
  no: row.bid_no,
  ord: row.bid_ord,
  closeAt: row.close_at ?? row.open_at ?? row.collected_at,
  cancelled: /취소/.test(row.notice_kind ?? "") || undefined,
});

/**
 * Rows asked for per list request. Supabase's API "Max rows" (1,000 by
 * default) caps every response whatever range is asked for, so listBids()
 * reads LIST_LIMIT rows in pages of this size.
 */
const LIST_PAGE = 1000;
/** The pre-0004 list query fetches extra rows: superseded 차수 and cancelled notices are dropped after. */
const LEGACY_LIST_FETCH = LIST_LIMIT * 2;
/**
 * Rows asked for per request on the pre-0004 path. Supabase's API "Max rows"
 * (1,000 by default) caps every response whatever range is asked for, so the
 * rows are read in pages, each starting where the rows received so far end.
 */
const LEGACY_PAGE = 1000;
/** Open rows the pre-0004 probe checks before it falls back to reading the list. */
const LEGACY_PROBE = 20;
/** PostgREST filter: not a 취소공고 (as bids_current's `cancelled`, toOrd and the mappers read notice_kind). */
const NOT_CANCELLED = "notice_kind.is.null,notice_kind.not.like.*취소*";
const PRESPEC_LIMIT = 300;
/** Ids per `.in()` filter, so the request URL stays short. */
const IN_CHUNK = 100;

function fail(what: string, error: { message: string }): never {
  throw new Error(`[supabase] ${what} 조회 실패: ${error.message}`);
}

/** PostgREST PGRST205 / Postgres 42P01: the relation does not exist (migration not applied). */
function isMissingRelation(error: { code?: string; message: string }, name: string): boolean {
  return error.code === "PGRST205" || error.code === "42P01" || (error.message.includes(name) && /not find|does not exist/i.test(error.message));
}

async function inChunks<T>(values: readonly string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < values.length; i += IN_CHUNK) out.push(...(await run(values.slice(i, i + IN_CHUNK))));
  return out;
}

/** The signed-in user, verified with Supabase Auth; null for a visitor or an unusable session. */
async function loadUser(supabase: ServerClient): Promise<User | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    // No session is the normal visitor case. Anything else (expired or revoked
    // session, Auth unreachable) also renders as a visitor; log only the kind.
    if (!isAuthSessionMissingError(error)) console.warn("[supabase] getUser failed:", error.code ?? error.name);
    return null;
  }
  return data.user;
}

let missingLastCollectedLogged = false;
let missingCurrentViewLogged = false;

function logMissingCurrentView(error: { code?: string; message: string }): void {
  if (missingCurrentViewLogged) return;
  missingCurrentViewLogged = true;
  console.warn(
    "[supabase] bids_current view missing (apply supabase/migrations/0004_feed_jobs_limits.sql); using the older list query:",
    error.code ?? error.message,
  );
}

type ListRow = Pick<BidRow, ListColumns> & SwReasons;
/** The open rows of bids_current (rows, exact count), or the error when the view is missing (before 0004). */
type CurrentRows = { rows: ListRow[]; total: number | null } | { missing: { code?: string; message: string } };

/**
 * Every open, not-cancelled SW notice in bids_current (0004): the latest 차수 of
 * every 공고번호 with a 차수 closing in the last day, cancelled or not, so
 * filtering here cannot let an earlier 차수 stand in for it.
 * Feeds show SW notices only: the collector keeps updating a stored row that a
 * later 면허 read shows is not SW, and sets is_sw = false on it.
 * The exact count (sent in Content-Range, which Max rows does not cap) tells
 * whether the list was cut by LIST_LIMIT. Supabase's Max rows (1,000 by
 * default) caps each response, so the list is read in pages of LIST_PAGE, each
 * starting where the rows received so far end, until LIST_LIMIT rows or every
 * matching row is in.
 */
async function readCurrentRows(supabase: Pick<ServerClient, "from">): Promise<CurrentRows> {
  const now = new Date();
  const rows: ListRow[] = [];
  let total: number | null = null;
  while (rows.length < LIST_LIMIT) {
    const from = rows.length;
    const to = Math.min(from + LIST_PAGE, LIST_LIMIT) - 1;
    const { data, error, count } = await supabase
      .from("bids_current")
      .select(LIST_COLUMNS, { count: from === 0 ? "exact" : undefined })
      .eq("is_sw", true)
      .gte("close_at", now.toISOString())
      .eq("cancelled", false)
      .order("close_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (error) {
      if (from === 0 && isMissingRelation(error, "bids_current")) return { missing: error };
      fail("bids_current", error);
    }
    if (from === 0) total = count ?? null;
    rows.push(...data);
    if (data.length === 0) break;
    // With a count, read until every matching row is in; without one, a
    // page shorter than asked for (which Max rows can also cause) ends it.
    if (total !== null ? rows.length >= total : data.length < to - from + 1) break;
  }
  return { rows, total };
}

/**
 * readCurrentRows() as `anon`, shared between requests (feed-cache.ts): a burst
 * of page views reads the view once instead of once each. `fallback` is the
 * request's own client, used only when the public client cannot be made.
 */
function sharedCurrentRows(fallback: ServerClient): Promise<CurrentRows> {
  return sharedFeed(
    "bids_current",
    async () => readCurrentRows((await createPublicClient()) ?? fallback),
    (read) => !("missing" in read),
  );
}

/** A DataSource over Supabase, or null when Supabase is not configured. */
export async function createSupabaseSource(): Promise<DataSource | null> {
  const supabase = await createClient();
  if (!supabase) return null;

  // One Auth round trip per request, shared by viewer, profile and watchlist,
  // and one watchlist read shared by the layout and the 관심 공고 page.
  let userPromise: Promise<User | null> | null = null;
  const currentUser = () => (userPromise ??= loadUser(supabase));
  let watchlistPromise: Promise<string[]> | null = null;

  /**
   * Before 0004_feed_jobs_limits.sql: the soonest-closing rows from `bids`,
   * deduplicated here. 차수 that closed within CLOSED_GRACE_MS are read too, so
   * a newer 차수 that already closed still hides an earlier open one (as
   * bids_current does); openBids() lists none of them.
   */
  const legacyListBids = async (now: Date) => {
    const rows: Pick<BidRow, ListColumns>[] = [];
    let total: number | null = null;
    while (rows.length < LEGACY_LIST_FETCH) {
      const from = rows.length;
      const to = Math.min(from + LEGACY_PAGE, LEGACY_LIST_FETCH) - 1;
      const { data, error, count } = await supabase
        .from("bids")
        .select(LIST_COLUMNS, { count: from === 0 ? "exact" : undefined })
        .eq("is_sw", true)
        .gte("close_at", new Date(now.getTime() - CLOSED_GRACE_MS).toISOString())
        .order("close_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
      if (error) fail("bids", error);
      if (from === 0) total = count ?? null;
      rows.push(...data);
      if (data.length === 0) break;
      // With a count, read until every matching row is in; without one, a
      // page shorter than asked for (which Max rows can also cause) ends it.
      if (total !== null ? rows.length >= total : data.length < to - from + 1) break;
    }
    const list = openBids(rows.map(toListBid), now);
    const cut = total !== null ? total > rows.length : rows.length >= LEGACY_LIST_FETCH;
    return { bids: list.bids, truncated: list.truncated || cut };
  };

  /**
   * hasOpenBids() before 0004: whether legacyListBids() would list a notice.
   * An open row that is not a 취소공고 is listed when it is the latest 차수
   * of its 공고번호 among the rows that query reads (SW, closing no earlier
   * than CLOSED_GRACE_MS ago), so an earlier 차수 of a cancelled notice, or
   * one a newer 차수 that already closed replaced, does not count. The
   * LEGACY_PROBE soonest-closing open rows are checked; only when every one
   * of them is replaced is the list itself read.
   */
  const legacyHasOpenBids = async (now: Date) => {
    const { data, error } = await supabase
      .from("bids")
      .select(ORD_COLUMNS)
      .eq("is_sw", true)
      .gte("close_at", now.toISOString())
      .or(NOT_CANCELLED)
      .order("close_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(LEGACY_PROBE);
    if (error) fail("bids", error);
    if (data.length === 0) return false;
    const since = new Date(now.getTime() - CLOSED_GRACE_MS).toISOString();
    const ords = await inChunks([...new Set(data.map((r) => r.bid_no))], async (chunk) => {
      const res = await supabase.from("bids").select(ORD_COLUMNS).eq("is_sw", true).gte("close_at", since).in("bid_no", chunk);
      if (res.error) fail("bid 차수", res.error);
      return res.data.map(toOrd);
    });
    const latest = latestByNo(ords);
    if (data.some((r) => latest.get(r.bid_no)?.id === r.id)) return true;
    if (data.length < LEGACY_PROBE) return false;
    return (await legacyListBids(now)).bids.length > 0;
  };

  return {
    mode: "live",

    async listBids() {
      const now = new Date();
      // Read at most once a minute per server instance and shared (see
      // sharedCurrentRows); notices that closed since the read are dropped here.
      // (getBid and getWatchedBids do not filter, so a saved or linked notice still opens.)
      const read = await sharedCurrentRows(supabase);
      if ("missing" in read) {
        logMissingCurrentView(read.missing);
        return legacyListBids(now);
      }
      const list = openBids(read.rows.map(toListBid), now);
      const cut = read.total !== null ? read.total > read.rows.length : read.rows.length >= LIST_LIMIT;
      return { bids: list.bids, truncated: list.truncated || cut };
    },

    async hasOpenBids() {
      // The shared list itself, so a page that also lists the notices (/, /company)
      // reads the database once, and every other page reuses that read.
      const now = new Date();
      const read = await sharedCurrentRows(supabase);
      if ("missing" in read) {
        logMissingCurrentView(read.missing);
        return legacyHasOpenBids(now);
      }
      return openBids(read.rows.map(toListBid), now).bids.length > 0;
    },

    async getBid(id) {
      if (!isBidId(id)) return null;
      const { data, error } = await supabase.from("bids").select(BID_COLUMNS).eq("id", id).maybeSingle();
      if (error) fail("bid", error);
      return data ? toBid(data) : null;
    },

    async listPrespecs() {
      const { data, error } = await supabase
        .from("prespecs")
        .select(PRESPEC_COLUMNS)
        .gte("opinion_close_at", new Date(Date.now() - CLOSED_GRACE_MS).toISOString())
        .order("opinion_close_at", { ascending: true })
        .limit(PRESPEC_LIMIT);
      if (error) {
        // Pre-specs are a side panel: an empty list beats an error screen.
        console.error("[supabase] prespecs 조회 실패:", error.code ?? error.message);
        return [];
      }
      return data.map(toPrespec);
    },

    async getWatchedBids(ids) {
      const wanted = uniqueIds(ids, isBidId, WATCH_LOOKUP_MAX);
      if (wanted.length === 0) return [];
      const now = new Date();
      const saved = await inChunks(wanted, async (chunk) => {
        const { data, error } = await supabase.from("bids").select(LIST_COLUMNS).in("id", chunk);
        if (error) fail("watched bids", error);
        return data.map(toListBid);
      });
      const nos = [...new Set(saved.map((b) => b.no))];
      const ords = await inChunks(nos, async (chunk) => {
        const { data, error } = await supabase.from("bids").select(ORD_COLUMNS).in("bid_no", chunk);
        if (error) fail("bid 차수", error);
        return data.map(toOrd);
      });
      return resolveWatched(wanted, saved, latestByNo(ords), now);
    },

    async getViewer(): Promise<Viewer> {
      const user = await currentUser();
      return { userId: user?.id ?? null, email: user?.email ?? null };
    },

    async getProfile() {
      const demo = demoProfile();
      const user = await currentUser();
      if (!user) return { profile: demo, customized: false };
      const { data, error } = await supabase.from("profiles").select("profile").eq("user_id", user.id).maybeSingle();
      if (error) fail("profiles", error);
      const profile = data ? profileFromJson(data.profile, demo) : null;
      return profile ? { profile, customized: true } : { profile: demo, customized: false };
    },

    getWatchlist() {
      return (watchlistPromise ??= (async () => {
        const user = await currentUser();
        if (!user) return [];
        const { data, error } = await supabase
          .from("watchlist")
          .select("bid_id")
          .eq("user_id", user.id)
          .order("created_at", { ascending: true });
        if (error) fail("watchlist", error);
        return data.map((r) => r.bid_id);
      })());
    },

    async lastCollectedAt() {
      // collection_runs is service-role only; 0002_auth_access.sql exposes just
      // this one timestamp through a SECURITY DEFINER function, so no secret
      // key is needed while rendering a visitor's page.
      const { data, error } = await supabase.rpc("last_collected_at");
      if (error) {
        if (!missingLastCollectedLogged) {
          missingLastCollectedLogged = true;
          console.warn(
            "[supabase] last_collected_at() unavailable (apply supabase/migrations/0002_auth_access.sql):",
            error.code ?? error.message,
          );
        }
        return null;
      }
      return typeof data === "string" && data ? data : null;
    },
  };
}
