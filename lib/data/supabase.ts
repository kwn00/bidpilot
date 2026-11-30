import "server-only";
import { isAuthSessionMissingError, type User } from "@supabase/supabase-js";
import { bidFromRow, prespecFromRow, profileFromJson } from "../db/mappers";
import type { BidRow, PrespecRow } from "../db/types";
import { demoProfile } from "../demo";
import { createClient, type ServerClient } from "../supabase/server";
import { openBids } from "./open-bids";
import { CLOSED_GRACE_MS, LIST_LIMIT, type DataSource, type Viewer } from "./source";

// Live data from Supabase, read with the request-bound client (publishable key
// + the viewer's session), so row level security decides what each query can
// see: notices and pre-specs for everyone, profile and watchlist rows only for
// their owner. No secret key is used on this path.
//
// Query errors throw with the PostgREST message (never a key or token);
// lib/data/index.ts and app/layout.tsx catch them and fall back.

// Columns the mappers read. `raw` (the whole OpenAPI item) and
// `extraction_meta` stay in the database; they can be large and no page shows them.
const BID_COLUMNS =
  "id,bid_no,bid_ord,title,agency,demand_agency,work_type,contract_method,award_method,method,est_price,budget,base_price,lower_rate,tech_ratio,price_ratio,local_gov,posted_at,question_at,close_at,open_at,notice_kind,changed_at,change_reason,urgent,notice_url,attachments,keywords,summary,scope,requirements,requirements_status,competition,collected_at";
const PRESPEC_COLUMNS = "id,title,agency,est_price,posted_at,opinion_close_at,linked_bid_ids,spec_urls,keywords,collected_at";

type UnreadBidColumns = "is_sw" | "raw" | "extraction_meta" | "updated_at";
type UnreadPrespecColumns = "is_sw" | "raw";

// bidFromRow / prespecFromRow take a full row but never read these columns.
const UNREAD_BID: Pick<BidRow, UnreadBidColumns> = { is_sw: true, raw: {}, extraction_meta: null, updated_at: "" };
const UNREAD_PRESPEC: Pick<PrespecRow, UnreadPrespecColumns> = { is_sw: true, raw: {} };

const toBid = (row: Omit<BidRow, UnreadBidColumns>) => bidFromRow({ ...row, ...UNREAD_BID });
const toPrespec = (row: Omit<PrespecRow, UnreadPrespecColumns>) => prespecFromRow({ ...row, ...UNREAD_PRESPEC });

/** Fetch a few more rows than the list shows: superseded 차수 and cancelled notices are dropped after. */
const LIST_FETCH = LIST_LIMIT * 2;
const PRESPEC_LIMIT = 300;

function fail(what: string, error: { message: string }): never {
  throw new Error(`[supabase] ${what} 조회 실패: ${error.message}`);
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

/** A DataSource over Supabase, or null when Supabase is not configured. */
export async function createSupabaseSource(): Promise<DataSource | null> {
  const supabase = await createClient();
  if (!supabase) return null;

  // One Auth round trip per request, shared by viewer, profile and watchlist.
  let userPromise: Promise<User | null> | null = null;
  const currentUser = () => (userPromise ??= loadUser(supabase));

  return {
    mode: "live",

    async listBids() {
      const now = new Date();
      const { data, error } = await supabase
        .from("bids")
        .select(BID_COLUMNS)
        .gte("close_at", new Date(now.getTime() - CLOSED_GRACE_MS).toISOString())
        .order("posted_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: true })
        .limit(LIST_FETCH);
      if (error) fail("bids", error);
      return openBids(data.map(toBid), now);
    },

    async getBid(id) {
      if (!id || id.length > 200) return null;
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
      if (error) fail("prespecs", error);
      return data.map(toPrespec);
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

    async getWatchlist() {
      const user = await currentUser();
      if (!user) return [];
      const { data, error } = await supabase
        .from("watchlist")
        .select("bid_id")
        .eq("user_id", user.id)
        .order("created_at", { ascending: true });
      if (error) fail("watchlist", error);
      return data.map((r) => r.bid_id);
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
