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
// With BIDPILOT_SIGNUPS=closed (app/login/signups.ts) no account is created,
// and the form never tells whether an address has an account. Supabase does
// answer differently: an unknown address is refused at once (otp_disabled),
// while only an address with an account reaches the mail step, with its
// per-address resend limit, SMTP errors and the time sending takes. So in
// closed mode every answer is "sent" except for errors that hit every address
// alike (Auth unreachable, the per-IP request limit), and every answer after
// the Auth call takes at least CLOSED_MIN_MS from the start of the request.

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

/**
 * Closed mode answers no sooner than this after the request arrived, so the
 * mail send that only a known address triggers does not show in the timing.
 * Sending through SMTP usually takes well under a second.
 */
const CLOSED_MIN_MS = 2_000;

async function padFrom(startedAt: number, minMs: number): Promise<void> {
  const wait = startedAt + minMs - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * Errors that hit every address alike, so showing them while sign-ups are
 * closed tells nothing about which addresses have accounts: Auth could not
 * be reached, or this IP sent too many requests (over_request_rate_limit;
 * the per-address over_email_send_rate_limit is different).
 */
function sameForEveryAddress(error: unknown): boolean {
  if (isAuthRetryableFetchError(error)) return true;
  return isAuthApiError(error) && error.code === "over_request_rate_limit";
}

/** What may be logged about an Auth error: its code, never the address or message. */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code ? code : "no code";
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
  const startedAt = Date.now();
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
  let error: unknown = null;
  try {
    ({ error } = await supabase.auth.signInWithOtp({
      email: parsed.data,
      options: { emailRedirectTo, shouldCreateUser: open },
    }));
  } catch (err) {
    error = err;
  }

  if (!open) {
    // Invitation only: the same answer, at the same pace, for every address
    // (the page says to ask for an invitation when no mail arrives).
    let state: LoginState = { status: "sent", email: parsed.data };
    if (error) {
      console.info("[auth] magic link not sent (sign-ups closed):", codeOf(error));
      if (sameForEveryAddress(error)) state = { status: "error", email: shown, error: messageFor(error) };
    }
    await padFrom(startedAt, CLOSED_MIN_MS);
    return state;
  }

  if (error) {
    // The code only: never the address.
    console.warn("[auth] magic link not sent:", codeOf(error));
    return { status: "error", email: shown, error: messageFor(error) };
  }
  return { status: "sent", email: parsed.data };
}
