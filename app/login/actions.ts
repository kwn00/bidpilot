"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAuthApiError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { z } from "zod";
import { createAuthClient, visitorIp } from "@/lib/supabase/auth-client";
import { safeNextPath } from "@/lib/supabase/redirect";
import { normalizeCode } from "./code";
import { signupsOpen } from "./signups";

// Sends the sign-in mail and checks the code from it. Both run on the server, so
// they work without JavaScript and set the session cookies themselves.
//
// The mail carries only a one-time code ({{ .Token }}, docs/AUTH.md 4): it works
// on any device (read the mail on a phone, type the code on the PC), and no
// link in the mail can be used up by a mail scanner that opens links.
// Both calls go through createAuthClient so Supabase's per-IP limits count
// the visitor, not this server (lib/supabase/auth-client.ts).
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
  /** `notice`: no new mail went out (asked again within a minute); the earlier code still works. */
  | { status: "sent"; email: string; error?: undefined; notice?: string }
  | { status: "error"; email: string; error: string };

/** `email` and `code` are echoed back so a failed try keeps the step and the typed digits. */
export type CodeState = { status: "idle" | "error"; email?: string; code?: string; error?: string };

const emailSchema = z.email().max(254);
/** Supabase's Email OTP Length is 6 by default and can be set up to 10. */
const codeSchema = z.string().regex(/^\d{6,10}$/);

const MSG = {
  invalidEmail: "이메일 주소를 확인해 주세요.",
  tooOften: "지금은 로그인 메일을 보낼 수 없어요. 잠시 뒤 다시 시도해 주세요. 이미 받은 코드가 있으면 \"이미 받은 코드가 있어요\"를 눌러 입력하세요.",
  notAuthorized: "이 주소로는 아직 로그인 메일을 보낼 수 없어요. 관리자에게 문의해 주세요.",
  inviteOnly: "초대받은 이메일 주소로만 로그인할 수 있어요. 주소를 확인하거나 관리자에게 문의해 주세요.",
  emailOff: "지금은 이메일 로그인을 쓸 수 없어요. 관리자에게 문의해 주세요.",
  network: "로그인 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  failed: "메일을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  unavailable: "이 환경에는 로그인이 설정되어 있지 않아요.",
  codeFormat: "메일에 있는 6자리 숫자를 입력해 주세요.",
  codeWrong: "코드가 맞지 않거나 만료됐어요. 숫자를 다시 확인하거나 새 코드를 받아 주세요.",
  busy: "로그인 요청이 많아 잠시 멈췄어요. 1분쯤 뒤 다시 시도해 주세요.",
  resendWait: "1분 안에는 새 메일을 보낼 수 없어요. 앞서 받은 메일의 코드를 입력하거나 잠시 뒤 다시 요청해 주세요.",
  codeFailed: "로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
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

export async function requestMagicLink(prev: LoginState, formData: FormData): Promise<LoginState> {
  const startedAt = Date.now();
  const raw = formData.get("email");
  const email = typeof raw === "string" ? raw.trim() : "";
  const shown = email.slice(0, 254);
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { status: "error", email: shown, error: MSG.invalidEmail };

  const nextRaw = formData.get("next");
  const next = safeNextPath(typeof nextRaw === "string" ? nextRaw : null);

  const supabase = await createAuthClient(visitorIp(await headers()));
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
      console.info("[auth] sign-in mail not sent (sign-ups closed):", codeOf(error));
      if (sameForEveryAddress(error)) state = { status: "error", email: shown, error: messageFor(error) };
    }
    await padFrom(startedAt, CLOSED_MIN_MS);
    return state;
  }

  if (error) {
    // The code only: never the address.
    console.warn("[auth] sign-in mail not sent:", codeOf(error));
    // Asked again for the address just sent to: Supabase refuses a new mail
    // within its resend interval, but the code already sent still works, so
    // stay on the code step. Only after a "sent" for the same address: the
    // same error code also means the project-wide mail cap, when nothing went out.
    // `resend_of`: the address whose code step the visitor just left (kept on the
    // client across reloads); it only changes which message is shown.
    const resendRaw = formData.get("resend_of");
    const resendOf = typeof resendRaw === "string" ? resendRaw.trim() : "";
    const sameAsLast = (prev.status === "sent" && prev.email === parsed.data) || resendOf === parsed.data;
    if (isAuthApiError(error) && error.code === "over_email_send_rate_limit" && sameAsLast) {
      return { status: "sent", email: parsed.data, notice: MSG.resendWait };
    }
    return { status: "error", email: shown, error: messageFor(error) };
  }
  return { status: "sent", email: parsed.data };
}

function codeMessageFor(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return MSG.network;
  if (!isAuthApiError(error)) return MSG.codeFailed;
  switch (error.code) {
    case "otp_expired":
    case "otp_disabled":
    case "validation_failed":
    case "user_not_found":
      return MSG.codeWrong;
    case "over_request_rate_limit":
      // A shared limit can be what ran out, so do not blame the visitor.
      return MSG.busy;
    default:
      if (error.status === 429) return MSG.busy;
      // A wrong or used code comes back as 401/403 ("Token has expired or is invalid").
      return error.status === 401 || error.status === 403 ? MSG.codeWrong : MSG.codeFailed;
  }
}

/**
 * Signs in with the one-time code from the mail. On success the session
 * cookies are set and the viewer goes to ?next (a same-origin path only).
 * A wrong, used or expired code, and an address without an account, all get
 * the same answer, so the form tells nothing about which addresses exist.
 */
export async function verifyLoginCode(_prev: CodeState, formData: FormData): Promise<CodeState> {
  const rawEmail = formData.get("email");
  const typedEmail = typeof rawEmail === "string" ? rawEmail.trim().slice(0, 254) : "";
  const email = emailSchema.safeParse(typedEmail);
  const rawCode = formData.get("code");
  const typed = typeof rawCode === "string" ? normalizeCode(rawCode).slice(0, 12) : "";
  const code = codeSchema.safeParse(typed);
  // Echoed back so the code step stays open with the message (and the digits).
  if (!email.success) return { status: "error", email: typedEmail, code: typed, error: MSG.invalidEmail };
  const back = { email: email.data, code: typed };
  if (!code.success) return { status: "error", ...back, error: MSG.codeFormat };

  const nextRaw = formData.get("next");
  const next = safeNextPath(typeof nextRaw === "string" ? nextRaw : null);

  const supabase = await createAuthClient(visitorIp(await headers()));
  if (!supabase) return { status: "error", ...back, error: MSG.unavailable };

  let error: unknown = null;
  try {
    ({ error } = await supabase.auth.verifyOtp({ email: email.data, token: code.data, type: "email" }));
  } catch (err) {
    error = err;
  }
  if (error) {
    // The code only: never the address or the digits.
    console.warn("[auth] sign-in code rejected:", codeOf(error));
    return { status: "error", ...back, error: codeMessageFor(error) };
  }
  redirect(next);
}
