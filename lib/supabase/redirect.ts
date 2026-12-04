// Where to send the viewer after signing in, and the /login links that ask
// for it. Pure, so it is unit-tested.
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
  // Dot segments can collapse into a leading "//" ("/.//evil.example",
  // "/a/..//evil.example"): the result would be read as another origin.
  if (url.pathname.startsWith("//")) return fallback;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/login" || path === "/auth" || path.startsWith("/auth/")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

const LOGIN = "/login";

/**
 * The in-app link to /login from the page at `pathname` (and `search`, with
 * or without its "?"). It carries ?next= so signing in returns to that page,
 * and only ever with a value safeNextPath keeps as it is. A query that
 * safeNextPath would reject (too long) is dropped and the path kept. Plain "/"
 * needs no ?next= (it is the default), and the sign-in pages themselves
 * (/login, /auth/...) or a missing path give plain /login.
 */
export function loginHref(pathname: string | null | undefined, search?: string | null): string {
  if (typeof pathname !== "string") return LOGIN;
  const query = search ? (search.startsWith("?") ? search : `?${search}`) : "";
  const candidates = query.length > 1 ? [`${pathname}${query}`, pathname] : [pathname];
  for (const candidate of candidates) {
    const next = safeNextPath(candidate, "");
    // Normalizing can lengthen a value (percent-encoding): keep only one a second pass leaves as it is.
    if (!next || safeNextPath(next, "") !== next) continue;
    return next === "/" ? LOGIN : `${LOGIN}?next=${encodeURIComponent(next)}`;
  }
  return LOGIN;
}
