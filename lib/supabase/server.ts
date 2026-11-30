import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { AppDatabase } from "./database";
import { publicSupabaseEnv } from "./env";

// Supabase client for Server Components, Server Actions and Route Handlers,
// bound to this request's cookies and the publishable key, so every query
// runs as the signed-in user (or anon) under row level security.
//
// Create one per request; never share it between requests.

export type ServerClient = ReturnType<typeof createServerClient<AppDatabase>>;

/** null when the public Supabase settings are missing (demo mode). */
export async function createClient(): Promise<ServerClient | null> {
  const env = publicSupabaseEnv();
  if (!env) return null;
  const cookieStore = await cookies();
  return createServerClient<AppDatabase>(env.url, env.key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // proxy.ts refreshes the session before rendering, so nothing is lost.
        }
        // The no-store headers the library passes here cannot be set through
        // cookies(). Pages are dynamic and actions and auth routes are never
        // cached, so there is no shared cache to keep the cookies out of.
      },
    },
  });
}
