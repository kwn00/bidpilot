import "server-only";
import { isAuthSessionMissingError, type User } from "@supabase/supabase-js";
import { bidFromRow, prespecFromRow, profileFromJson } from "../db/mappers";
import type { BidRow, PrespecRow } from "../db/types";
import { isBidId } from "../domain/ids";
import { demoProfile } from "../demo";
import { createClient, type ServerClient } from "../supabase/server";
import { latestByNo, listBid, openBids, resolveWatched, uniqueIds, type LatestOrd } from "./open-bids";
import { CLOSED_GRACE_MS, LIST_LIMIT, WATCH_LOOKUP_MAX, type DataSource, type Viewer } from "./source";

// Live data from Supabase, read with the request-bound client (publishable key
// + the viewer's session), so row level security decides what each query can
// see: notices and pre-specs for everyone, profile and watchlist rows only for
// their owner. No secret key is used on this path.
//
// Query errors throw with the PostgREST message (never a key or token);
// lib/data/index.ts, app/layout.tsx and the pages catch them and fall back.
// listPrespecs() is the exception: it logs and returns [].
// lastCollectedAt() reads only last_collected_at(), which counts 'ok' runs;
// nothing here reads collection_runs.status ('warning' is not a success).

// Columns the mappers read for a full notice. `raw` (the whole OpenAPI item)
// and `extraction_meta` stay in the database; they can be large and no page shows them.
const BID_COLUMNS =
  "id,bid_no,bid_ord,title,agency,demand_agency,work_type,contract_method,award_method,method,est_price,budget,base_price,lower_rate,tech_ratio,price_ratio,local_gov,posted_at,question_at,close_at,open_at,notice_kind,changed_at,change_reason,urgent,notice_url,attachments,keywords,summary,scope,requirements,requirements_status,competition,collected_at";
// What list cards, filters and the in-browser eligibility match read (see listBid).
const LIST_COLUMNS =
  "id,bid_no,bid_ord,title,agency,demand_agency,work_type,contract_method,method,est_price,local_gov,posted_at,close_at,open_at,notice_kind,changed_at,urgent,keywords,requirements,requirements_status,competition,collected_at";
// Enough to tell which 차수 of a 공고번호 is the newest and whether it is a 취소공고.
const ORD_COLUMNS = "id,bid_no,bid_ord,notice_kind,close_at,open_at,collected_at";
const PRESPEC_COLUMNS = "id,title,agency,est_price,posted_at,opinion_close_at,linked_bid_ids,spec_urls,keywords,collected_at";

type UnreadBidColumns = "is_sw" | "raw" | "extraction_meta" | "updated_at";
type ListColumns =
  | "id" | "bid_no" | "bid_ord" | "title" | "agency" | "demand_agency" | "work_type" | "contract_method" | "method"
  | "est_price" | "local_gov" | "posted_at" | "close_at" | "open_at" | "notice_kind" | "changed_at" | "urgent"
  | "keywords" | "requirements" | "requirements_status" | "competition" | "collected_at";
type OrdRow = Pick<BidRow, "id" | "bid_no" | "bid_ord" | "notice_kind" | "close_at" | "open_at" | "collected_at">;
type UnreadPrespecColumns = "is_sw" | "raw";

// bidFromRow / prespecFromRow take a full row; these fill the columns not selected.
const UNREAD_BID: Pick<BidRow, UnreadBidColumns> = { is_sw: true, raw: {}, extraction_meta: null, updated_at: "" };
const UNREAD_LIST: Omit<BidRow, ListColumns> = {
  ...UNREAD_BID,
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

const toBid = (row: Omit<BidRow, UnreadBidColumns>) => bidFromRow({ ...row, ...UNREAD_BID });
const toListBid = (row: Pick<BidRow, ListColumns>) => listBid(bidFromRow({ ...UNREAD_LIST, ...row }));
const toPrespec = (row: Omit<PrespecRow, UnreadPrespecColumns>) => prespecFromRow({ ...row, ...UNREAD_PRESPEC });
const toOrd = (row: OrdRow): LatestOrd => ({
  id: row.id,
  no: row.bid_no,
  ord: row.bid_ord,
  closeAt: row.close_at ?? row.open_at ?? row.collected_at,
  cancelled: /취소/.test(row.notice_kind ?? "") || undefined,
});

/** The pre-0004 list query fetches extra rows: superseded 차수 and cancelled notices are dropped after. */
const LEGACY_LIST_FETCH = LIST_LIMIT * 2;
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

/** A DataSource over Supabase, or null when Supabase is not configured. */
export async function createSupabaseSource(): Promise<DataSource | null> {
  const supabase = await createClient();
  if (!supabase) return null;

  // One Auth round trip per request, shared by viewer, profile and watchlist,
  // and one watchlist read shared by the layout and the 관심 공고 page.
  let userPromise: Promise<User | null> | null = null;
  const currentUser = () => (userPromise ??= loadUser(supabase));
  let watchlistPromise: Promise<string[]> | null = null;

  /** Before 0004_feed_jobs_limits.sql: newest-closing rows from `bids`, deduplicated here. */
  const legacyListBids = async (now: Date) => {
    const { data, error } = await supabase
      .from("bids")
      .select(LIST_COLUMNS)
      .eq("is_sw", true)
      .gte("close_at", new Date(now.getTime() - CLOSED_GRACE_MS).toISOString())
      .order("close_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(LEGACY_LIST_FETCH);
    if (error) fail("bids", error);
    const list = openBids(data.map(toListBid), now);
    return { bids: list.bids, truncated: list.truncated || data.length >= LEGACY_LIST_FETCH };
  };

  return {
    mode: "live",

    async listBids() {
      const now = new Date();
      // bids_current (0004) holds the latest 차수 of every open 공고번호, cancelled
      // or not, so filtering here cannot let an earlier 차수 stand in for it.
      // Feeds show SW notices only: the collector keeps updating a stored row
      // that a later 면허 read shows is not SW, and sets is_sw = false on it.
      // (getBid and getWatchedBids do not filter, so a saved or linked notice still opens.)
      // One row past the limit tells whether the list was cut.
      const { data, error } = await supabase
        .from("bids_current")
        .select(LIST_COLUMNS)
        .eq("is_sw", true)
        .gte("close_at", new Date(now.getTime() - CLOSED_GRACE_MS).toISOString())
        .eq("cancelled", false)
        .order("close_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(LIST_LIMIT + 1);
      if (error) {
        if (!isMissingRelation(error, "bids_current")) fail("bids_current", error);
        if (!missingCurrentViewLogged) {
          missingCurrentViewLogged = true;
          console.warn(
            "[supabase] bids_current view missing (apply supabase/migrations/0004_feed_jobs_limits.sql); using the older list query:",
            error.code ?? error.message,
          );
        }
        return legacyListBids(now);
      }
      return openBids(data.map(toListBid), now);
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
