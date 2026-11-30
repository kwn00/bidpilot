import { createBrowserClient } from "@supabase/ssr";
import type { AppDatabase } from "./database";
import { publicSupabaseEnv } from "./env";

// Supabase client for Client Components. The session lives in cookies (not
// localStorage) so the server sees the same sign-in. Only the publishable key
// is used, so everything goes through row level security.
//
// Sign-in, sign-out and all writes go through the server (app/login/actions.ts,
// app/auth/*, lib/data/actions.ts); use this only for reads a client component
// cannot get from its server parent.

export type BrowserClient = ReturnType<typeof createBrowserClient<AppDatabase>>;

/** The page's shared client, or null when Supabase is not configured (demo mode). */
export function createClient(): BrowserClient | null {
  const env = publicSupabaseEnv();
  if (!env) return null;
  return createBrowserClient<AppDatabase>(env.url, env.key);
}
