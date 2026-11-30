// Where to send the viewer after signing in. Pure, so it is unit-tested.
//
// `next` comes from the URL (?next=...), so it is attacker-controlled. Only a
// same-origin relative path is accepted; anything that could leave the site
// (//evil.example, /\evil.example, https://..., javascript:...) or that would
// loop back into the auth flow falls back to "/".

const MAX_NEXT_LENGTH = 512;
const BASE = "https://bidpilot.invalid";

export function safeNextPath(raw: string | null | undefined, fallback = "/"): string {
  if (typeof raw !== "string") return fallback;
  const next = raw.trim();
  if (!next || next.length > MAX_NEXT_LENGTH) return fallback;
  // Must be a path: one leading slash, then not a second slash or backslash
  // (browsers treat "//host" and "/\host" as another origin).
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  // No backslashes or control characters anywhere: some parsers turn them into slashes.
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/login" || path === "/auth" || path.startsWith("/auth/")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
