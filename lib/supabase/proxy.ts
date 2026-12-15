import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { AppDatabase } from "./database";
import { publicSupabaseEnv } from "./env";

// Session refresh for proxy.ts, following the @supabase/ssr pattern: read the
// request cookies, let the client refresh an expired access token, and write
// the new cookies both onto the request (so this render sees them) and onto
// the response (so the browser keeps them). Server Components cannot set
// cookies, so this is the one place a refresh can be persisted on navigation.
//
// No "server-only" import: proxy code is bundled separately from the app.
// Only the publishable key is used here.

/** Supabase stores the session in cookies named sb-<project>-auth-token[.N]. */
function hasAuthCookie(request: NextRequest): boolean {
  return request.cookies.getAll().some((c) => c.name.startsWith("sb-"));
}

/**
 * `extraRequestHeaders` are added to the request this render sees (proxy.ts
 * passes the Content-Security-Policy so Next.js can read its nonce). They are
 * not sent to the browser.
 */
export async function updateSession(
  request: NextRequest,
  extraRequestHeaders: Record<string, string> = {},
): Promise<NextResponse> {
  // Read request.headers on every call: setAll below changes the cookies first.
  const next = () => {
    const headers = new Headers(request.headers);
    for (const [key, value] of Object.entries(extraRequestHeaders)) headers.set(key, value);
    return NextResponse.next({ request: { headers } });
  };

  const env = publicSupabaseEnv();
  if (!env) return next();

  // When a link's redirect URL is not on the project's allow list, Supabase
  // falls back to the Site URL, so the code arrives at "/?code=...". Hand it
  // to the callback instead of leaving the viewer signed out on the home page.
  const { pathname, searchParams } = request.nextUrl;
  if (pathname === "/" && (searchParams.has("code") || searchParams.has("token_hash"))) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/callback";
    return NextResponse.redirect(url);
  }

  // A visitor who never signed in: nothing to refresh.
  if (!hasAuthCookie(request)) return next();

  let response = next();
  try {
    const supabase = createServerClient<AppDatabase>(env.url, env.key, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = next();
          for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
          // Cache-Control: private, no-store (and friends): a response that
          // carries a session cookie must never be cached and served to someone else.
          for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        },
      },
    });
    // Refreshes the session when the access token has expired. Keep this
    // directly after creating the client: anything in between could see a
    // stale session.
    await supabase.auth.getClaims();
  } catch (err) {
    // Never block a page because Supabase Auth is unreachable or misconfigured;
    // the page renders as a visitor and the next navigation tries again.
    console.error("[proxy] session refresh skipped:", err instanceof Error ? err.name : "unknown error");
  }
  return response;
}
