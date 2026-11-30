"use server";

import { headers } from "next/headers";
import { isAuthApiError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/supabase/redirect";
import { signupsOpen } from "./signups";

// Sends the magic link. Runs on the server so it works without JavaScript and
// so the code verifier cookie (PKCE) is set by the same server that later
// exchanges the code in app/auth/callback/route.ts.
//
// With BIDPILOT_SIGNUPS=closed (app/login/signups.ts) no account is created:
// Supabase refuses an unknown address, and the form answers exactly as for a
// sent link, so it never tells whether an address has an account.

export type LoginState =
  | { status: "idle"; email: string; error?: undefined }
  | { status: "sent"; email: string; error?: undefined }
  | { status: "error"; email: string; error: string };

const emailSchema = z.email().max(254);

const MSG = {
  invalidEmail: "이메일 주소를 확인해 주세요.",
  tooOften: "메일을 너무 자주 요청했어요. 1분쯤 뒤에 다시 시도해 주세요.",
  notAuthorized: "이 주소로는 아직 로그인 메일을 보낼 수 없어요. 관리자에게 문의해 주세요.",
  inviteOnly: "초대받은 이메일 주소로만 로그인할 수 있어요. 주소를 확인하거나 관리자에게 문의해 주세요.",
  emailOff: "지금은 이메일 로그인을 쓸 수 없어요. 관리자에게 문의해 주세요.",
  network: "로그인 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  failed: "메일을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  unavailable: "이 환경에는 로그인이 설정되어 있지 않아요.",
} as const;

/** This site's origin, from the request the browser just made. */
async function requestOrigin(): Promise<string | null> {
  const h = await headers();
  // Next.js has already checked that a server action's Origin matches its Host.
  const origin = h.get("origin");
  if (origin && /^https?:\/\/[^/\s]+$/i.test(origin)) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host || /[/\s]/.test(host)) return null;
  const proto = h.get("x-forwarded-proto") ?? (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

/** Supabase's answer to `shouldCreateUser: false` for an address without an account. */
function isNoAccount(error: unknown): boolean {
  if (!isAuthApiError(error)) return false;
  if (error.code === "otp_disabled" || error.code === "signup_disabled" || error.code === "user_not_found") return true;
  return /signups? not allowed/i.test(error.message);
}

function messageFor(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return MSG.network;
  if (!isAuthApiError(error)) return MSG.failed;
  switch (error.code) {
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return MSG.tooOften;
    case "email_address_invalid":
    case "validation_failed":
      return MSG.invalidEmail;
    case "email_address_not_authorized":
      return MSG.notAuthorized;
    case "signup_disabled":
    case "otp_disabled":
      return MSG.inviteOnly;
    case "email_provider_disabled":
      return MSG.emailOff;
    default:
      return error.status === 429 ? MSG.tooOften : MSG.failed;
  }
}

export async function requestMagicLink(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const raw = formData.get("email");
  const email = typeof raw === "string" ? raw.trim() : "";
  const shown = email.slice(0, 254);
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { status: "error", email: shown, error: MSG.invalidEmail };

  const nextRaw = formData.get("next");
  const next = safeNextPath(typeof nextRaw === "string" ? nextRaw : null);

  const supabase = await createClient();
  const origin = await requestOrigin();
  if (!supabase || !origin) return { status: "error", email: shown, error: MSG.unavailable };

  // Always carry ?next= (even "/"), so an email template built on
  // {{ .RedirectTo }} can append its own parameters with "&" (docs/AUTH.md).
  const emailRedirectTo = `${origin}/auth/callback?next=${encodeURIComponent(next)}`;
  const open = signupsOpen();
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { emailRedirectTo, shouldCreateUser: open },
  });
  if (error && !open && isNoAccount(error)) {
    // Invitation only: the same answer as a sent link (the page says to ask for an invitation).
    console.info("[auth] magic link not sent: no account and sign-ups are closed");
    return { status: "sent", email: parsed.data };
  }
  if (error) {
    // The code only: never the address.
    console.warn("[auth] magic link not sent:", error.code ?? error.name);
    return { status: "error", email: shown, error: messageFor(error) };
  }
  return { status: "sent", email: parsed.data };
}
