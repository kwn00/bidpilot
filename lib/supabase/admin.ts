import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AppDatabase } from "./database";
import { supabaseUrl } from "./env";

// Service-role Supabase client for server jobs (collector, extraction).
// SUPABASE_SECRET_KEY bypasses row level security: use it only in scheduled
// jobs and scripts, never in code that runs for a visitor's request (pages,
// layouts, server actions), and never log or send its value anywhere.
// Two exceptions. lib/supabase/auth-client.ts uses the key only for Supabase
// Auth sign-in calls (to forward the visitor's IP), never for data. And
// lib/ai/usage.ts: the Claude routes call only the
// consume_ai_call() function with it, after the user is authenticated, because
// that function is executable by the service role alone (0003_ai_usage.sql).
// Visitor-facing reads use lib/supabase/server.ts instead, under RLS.

export type AdminClient = SupabaseClient<AppDatabase>;

/** True when both values the admin client needs are present (values are not read beyond presence). */
export function adminConfigured(): boolean {
  return Boolean(supabaseUrl() && process.env.SUPABASE_SECRET_KEY?.trim());
}

/**
 * A new service-role client with no session persistence. Throws a clear error
 * (naming the variables, never their values) when they are missing; callers
 * that can run without a database check adminConfigured() first.
 */
export function createAdminClient(): AdminClient {
  const url = supabaseUrl();
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) {
    throw new Error("Supabase admin client unavailable: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY");
  }
  return createClient<AppDatabase>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
