import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createAuthClient, visitorIp } from "@/lib/supabase/auth-client";
import { safeNextPath } from "@/lib/supabase/redirect";

// Where email links land (invites, older sign-in links). Two link shapes are accepted:
// - ?code=... (PKCE, the default): exchanged with the code verifier cookie that
//   app/login/actions.ts set in this browser when the link was requested.
// - ?token_hash=...&type=email|invite: works in any browser (the Invite user
//   template in docs/AUTH.md 3). Sign-in mails carry a code instead (app/login).
// On success the session cookies are set and the viewer goes to ?next (a
// same-origin path only, never an absolute URL) or /. On failure: /login with
// an error code the page explains.

export const dynamic = "force-dynamic";

const EMAIL_TYPES: readonly EmailOtpType[] = ["email", "magiclink", "signup", "invite"];

function redirectTo(request: NextRequest, path: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, request.nextUrl.origin), { status: 303 });
  // Carries Set-Cookie with the session: never cache it.
  res.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
  return res;
}

function toLogin(request: NextRequest, error: "link" | "unavailable", next: string): NextResponse {
  const q = new URLSearchParams({ error });
  if (next !== "/") q.set("next", next);
  return redirectTo(request, `/login?${q.toString()}`);
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const next = safeNextPath(params.get("next"));

  // Per-visitor Supabase limits (lib/supabase/auth-client.ts).
  const supabase = await createAuthClient(visitorIp(request.headers));
  if (!supabase) return toLogin(request, "unavailable", next);

  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const type = params.get("type");

  let failed: { code?: string; name: string } | null = null;
  if (code) {
    const flowId = params.get("sb_flow_id");
    const { error } = await supabase.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (error) failed = error;
  } else if (tokenHash && type && EMAIL_TYPES.includes(type)) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
    if (error) failed = error;
  } else {
    // Supabase sends ?error=...&error_code=otp_expired when the link was already used or expired.
    failed = { code: params.get("error_code") ?? undefined, name: "missing code" };
  }

  if (failed) {
    console.warn("[auth] sign-in link rejected:", failed.code ?? failed.name);
    return toLogin(request, "link", next);
  }
  return redirectTo(request, next);
}
