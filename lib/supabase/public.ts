import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AppDatabase } from "./database";
import { publicSupabaseEnv } from "./env";

// Supabase client with the publishable key and no session: every query runs as
// `anon`, exactly what a signed-out visitor sees under row level security.
// For public data that one server read can share between requests (the open
// notice list, lib/data/feed-cache.ts), so the shared read never carries one
// visitor's session into another visitor's page.

export type PublicClient = SupabaseClient<AppDatabase>;

/** A new anon client, or null when the public Supabase settings are missing (demo mode). */
export function createPublicClient(): PublicClient | null {
  const env = publicSupabaseEnv();
  if (!env) return null;
  return createClient<AppDatabase>(env.url, env.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
