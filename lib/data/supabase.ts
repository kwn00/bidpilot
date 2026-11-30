import "server-only";
import type { DataSource } from "./source";

// STUB — the auth agent replaces this file with the Supabase-backed source
// (reads bids/prespecs with the publishable key, profile and watchlist for the
// signed-in user). Keep the export name and signature: lib/data/index.ts
// imports it lazily and falls back to demo data when it returns null.

export async function createSupabaseSource(): Promise<DataSource | null> {
  return null;
}
