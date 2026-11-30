// Row types mirroring supabase/migrations/0001_init.sql, plus the `Database`
// shape supabase-js takes as a generic (`createClient<Database>(...)`).
// Keep these as `type` aliases, not interfaces: supabase-js requires rows to
// be assignable to Record<string, unknown>, which interfaces are not.
//
// Value conventions from PostgREST: timestamptz → ISO string, bigint → number,
// numeric → number (typed `number | string` because some clients send strings),
// jsonb → parsed JSON. Read jsonb columns through lib/db/mappers.ts, which
// validates them.

import type { ContractMethod, RequirementsStatus } from "../domain/types";

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

// ---- public.bids ---------------------------------------------------------------

export type BidRow = {
  /** bid_no || '-' || bid_ord */
  id: string;
  bid_no: string;
  bid_ord: string;
  title: string;
  /** 공고기관 */
  agency: string;
  /** 수요기관 */
  demand_agency: string | null;
  /** 일반용역 / 기술용역 ... */
  work_type: string | null;
  is_sw: boolean;
  /** raw 계약체결방법명 */
  contract_method: string | null;
  /** raw 낙찰방법명 */
  award_method: string | null;
  method: ContractMethod;
  est_price: number | null;
  budget: number | null;
  base_price: number | null;
  /** numeric(7,3) */
  lower_rate: number | string | null;
  tech_ratio: number | null;
  price_ratio: number | null;
  local_gov: boolean;
  posted_at: string | null;
  question_at: string | null;
  close_at: string | null;
  open_at: string | null;
  notice_kind: string | null;
  changed_at: string | null;
  change_reason: string | null;
  urgent: boolean;
  notice_url: string | null;
  /** [{ name, url }] */
  attachments: Json;
  keywords: string[];
  summary: string | null;
  scope: string[];
  /** domain Requirement[] */
  requirements: Json;
  requirements_status: RequirementsStatus;
  /** ExtractionMeta */
  extraction_meta: Json | null;
  /** domain Competition */
  competition: Json | null;
  raw: Json;
  collected_at: string;
  updated_at: string;
};

/** Columns with a default may be left out on insert. */
export type BidInsert = Pick<BidRow, "id" | "bid_no" | "title" | "agency"> &
  Partial<Omit<BidRow, "id" | "bid_no" | "title" | "agency">>;
export type BidUpdate = Partial<BidRow>;

/** What the extraction job records in `bids.extraction_meta`. */
export type ExtractionMeta = {
  model?: string;
  files?: { name: string; url?: string; kind?: string; chars?: number; error?: string }[];
  truncated?: boolean;
  /** ISO timestamp */
  at?: string;
  error?: string;
};

// ---- public.prespecs -----------------------------------------------------------

export type PrespecRow = {
  /** 사전규격등록번호 */
  id: string;
  title: string;
  agency: string;
  est_price: number | null;
  posted_at: string | null;
  opinion_close_at: string | null;
  is_sw: boolean;
  linked_bid_ids: string[];
  /** [{ name, url }] */
  spec_urls: Json;
  keywords: string[];
  raw: Json;
  collected_at: string;
};

export type PrespecInsert = Pick<PrespecRow, "id" | "title" | "agency"> &
  Partial<Omit<PrespecRow, "id" | "title" | "agency">>;
export type PrespecUpdate = Partial<PrespecRow>;

// ---- public.collection_runs ----------------------------------------------------

/** 0004 adds "warning": finished, but the result looks wrong (e.g. a weekday run with no notices). */
export type CollectionRunStatus = "running" | "ok" | "warning" | "error";

export type CollectionRunRow = {
  id: number;
  /** 'collect' | 'extract' */
  job: string;
  track: string | null;
  window_from: string | null;
  window_to: string | null;
  started_at: string;
  finished_at: string | null;
  fetched: number;
  kept: number;
  upserted: number;
  status: CollectionRunStatus;
  error: string | null;
};

export type CollectionRunInsert = Pick<CollectionRunRow, "job"> & Partial<Omit<CollectionRunRow, "id" | "job">>;
export type CollectionRunUpdate = Partial<Omit<CollectionRunRow, "id">>;

// ---- public.job_claims (0004) ----------------------------------------------------

/** One row per scheduled execution a job has started; a second delivery finds it and stops. */
export type JobClaimRow = {
  job: string;
  execution_id: string;
  schedule_name: string | null;
  claimed_at: string;
};

export type JobClaimInsert = Pick<JobClaimRow, "job" | "execution_id"> & Partial<Omit<JobClaimRow, "job" | "execution_id">>;
export type JobClaimUpdate = Partial<JobClaimRow>;

// ---- public.bids_current (0004 view) ---------------------------------------------

/**
 * The latest 차수 of every 공고번호 with a 차수 closing no earlier than now − 1 day.
 * The latest 차수 is kept even when it is cancelled or has no close_at, so filter
 * on close_at and `cancelled` after reading.
 */
export type BidCurrentRow = BidRow & { cancelled: boolean };

// ---- public.profiles -----------------------------------------------------------

export type ProfileRow = {
  user_id: string;
  /** domain Profile */
  profile: Json;
  updated_at: string;
};

export type ProfileInsert = Pick<ProfileRow, "user_id" | "profile"> & Partial<Pick<ProfileRow, "updated_at">>;
export type ProfileUpdate = Partial<ProfileRow>;

// ---- public.watchlist ----------------------------------------------------------

export type WatchRow = {
  user_id: string;
  bid_id: string;
  created_at: string;
};

export type WatchInsert = Pick<WatchRow, "user_id" | "bid_id"> & Partial<Pick<WatchRow, "created_at">>;
export type WatchUpdate = Partial<WatchRow>;

// ---- supabase-js generic ---------------------------------------------------------

type Table<Row, Insert, Update, Relationships extends unknown[] = []> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: Relationships;
};

export type Database = {
  public: {
    Tables: {
      bids: Table<BidRow, BidInsert, BidUpdate>;
      prespecs: Table<PrespecRow, PrespecInsert, PrespecUpdate>;
      collection_runs: Table<CollectionRunRow, CollectionRunInsert, CollectionRunUpdate>;
      job_claims: Table<JobClaimRow, JobClaimInsert, JobClaimUpdate>;
      profiles: Table<ProfileRow, ProfileInsert, ProfileUpdate>;
      watchlist: Table<
        WatchRow,
        WatchInsert,
        WatchUpdate,
        [
          {
            foreignKeyName: "watchlist_bid_id_fkey";
            columns: ["bid_id"];
            isOneToOne: false;
            referencedRelation: "bids";
            referencedColumns: ["id"];
          },
        ]
      >;
    };
    Views: {
      bids_current: { Row: BidCurrentRow; Relationships: [] };
    };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
