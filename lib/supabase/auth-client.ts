import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { AppDatabase } from "./database";
import { publicSupabaseEnv } from "./env";
import { createClient, type ServerClient } from "./server";

// Supabase client for the sign-in calls only (signInWithOtp, verifyOtp,
// exchangeCodeForSession), so Supabase Auth's per-IP limits count each
// visitor instead of this server.
//
// Without it, every sign-in request reaches Supabase from Vercel's outgoing
// IP: a few wrong codes a minute from anyone would use up the shared
// /auth/v1/verify limit and lock every visitor out. Supabase reads the
// visitor's address from the Sb-Forwarded-For header, but only on requests
// made with a secret key and only once "IP address forwarding" is turned on
// (Authentication → Rate Limits). Until then the header is ignored and the
// limits behave as before.
//
// SUPABASE_SECRET_KEY bypasses row level security. This client must never be
// used for data queries: only for the Auth calls above. Without the secret key
// or a usable visitor IP it falls back to the normal publishable-key client.

/** The visitor's IP as Vercel reports it (it overwrites these headers), or null. */
export function visitorIp(h: Headers): string | null {
  const real = h.get("x-real-ip")?.trim();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = real || forwarded || "";
  // IPv4 or IPv6 characters only, bounded: never pass anything else upstream.
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : null;
}

let legacyLogged = false;

export async function createAuthClient(ip: string | null): Promise<ServerClient | null> {
  const env = publicSupabaseEnv();
  if (!env) return null;
  const secret = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!secret || !ip) return createClient();
  // Supabase honours Sb-Forwarded-For only with the new secret keys; a legacy
  // service_role JWT would just send service-role credentials for nothing.
  if (!secret.startsWith("sb_secret_")) {
    if (!legacyLogged) {
      legacyLogged = true;
      console.warn("[auth] SUPABASE_SECRET_KEY is not an sb_secret_ key; visitor IPs are not forwarded to Supabase Auth");
    }
    return createClient();
  }
  const cookieStore = await cookies();
  return createServerClient<AppDatabase>(env.url, secret, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Only server actions and route handlers call this; both can set cookies.
        }
      },
    },
    global: { headers: { "Sb-Forwarded-For": ip } },
  });
}
