// The public Supabase settings, or null when they are missing or malformed.
// Shared by the server, browser and proxy clients. Both values are public by
// design (the publishable key only works through row level security), and
// `process.env.NEXT_PUBLIC_*` must be read literally so Next.js can inline it
// into the browser bundle at build time.

export interface PublicSupabaseEnv {
  url: string;
  key: string;
}

export function publicSupabaseEnv(): PublicSupabaseEnv | null {
  const url = supabaseUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  return url && key ? { url, key } : null;
}

/** NEXT_PUBLIC_SUPABASE_URL when it is an http(s) URL, else null. */
export function supabaseUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!url) return null;
  // A malformed URL would make every client constructor throw; treat it as
  // "not configured" so the app stays in demo mode instead of failing.
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}
