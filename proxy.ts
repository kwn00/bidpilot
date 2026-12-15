import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";
import { createNonce, cspForRequest } from "@/lib/security/csp";

// Runs before every page render to
// 1. set the Content-Security-Policy with a fresh nonce (lib/security/csp.ts).
//    Next.js reads the nonce from the request header and puts it on its own
//    scripts; the browser gets the same policy on the response.
// 2. keep the Supabase sign-in fresh (see lib/supabase/proxy.ts). It only
//    refreshes cookies: it never redirects, because every page also works for
//    visitors. Authorization lives in row level security and in each server
//    action, not here. Skipped when Supabase is not configured or the request
//    has no auth cookie.

export async function proxy(request: NextRequest) {
  const csp = cspForRequest(createNonce());
  const response = await updateSession(request, { "content-security-policy": csp });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    /*
     * Everything except:
     * - _next/static, _next/image: build output and image optimization
     * - api/jobs: scheduled jobs (no user session; called by Vercel Schedules)
     * - auth/: the callback and sign-out routes set the session cookies
     *   themselves; refreshing here first could race them. They only redirect,
     *   so they need no policy.
     * - files with a static asset extension (icons, images, fonts, ...)
     */
    "/((?!_next/static|_next/image|api/jobs|auth/|.*\\.(?:ico|png|jpg|jpeg|gif|webp|avif|svg|css|js|map|txt|xml|webmanifest|woff2?)$).*)",
  ],
};
