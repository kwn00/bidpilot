// The supabase-js `Database` generic for every client in this folder:
// the tables from lib/db/types.ts (which mirror 0001_init.sql) plus the SQL
// functions added by later migrations. Fold this into lib/db/types.ts when
// that file is next regenerated.

import type { Database } from "../db/types";

export type AppDatabase = {
  public: Omit<Database["public"], "Functions"> & {
    Functions: {
      /** 0002: max(finished_at) of successful collect runs; callable by anon and authenticated. */
      last_collected_at: { Args: never; Returns: string | null };
      /**
       * 0003, changed in 0004: count one Claude call for (user, KST day) under a per-user
       * limit and an optional service-wide daily cap. Returns the user's new count, null
       * when the user's limit is reached, or -1 when the service-wide cap is reached.
       * Service role only.
       */
      consume_ai_call: {
        Args: { p_user: string; p_day: string; p_limit: number; p_global_limit?: number | null };
        Returns: number | null;
      };
      /** 0004: clear `raw` on notices and pre-specs closed more than p_days ago (min 30); service role only. */
      prune_closed_raw: { Args: { p_days?: number }; Returns: number };
    };
  };
};
