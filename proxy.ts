import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Runs before every page render to keep the Supabase sign-in fresh (see
// lib/supabase/proxy.ts). It only refreshes cookies: it never redirects,
// because every page also works for visitors. Authorization lives in row level
// security and in each server action, not here.
//
// Skipped when Supabase is not configured or the request has no auth cookie.

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Everything except:
     * - _next/static, _next/image: build output and image optimization
     * - api/jobs: scheduled jobs (no user session; called by Vercel Schedules)
     * - auth/: the callback and sign-out routes set the session cookies
     *   themselves; refreshing here first could race them
     * - files with a static asset extension (icons, images, fonts, ...)
     */
    "/((?!_next/static|_next/image|api/jobs|auth/|.*\\.(?:ico|png|jpg|jpeg|gif|webp|avif|svg|css|js|map|txt|xml|webmanifest|woff2?)$).*)",
  ],
};
