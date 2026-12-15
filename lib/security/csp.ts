// Content-Security-Policy for every page, set per request by proxy.ts.
//
// Scripts run only from this origin or with the per-request nonce. Next.js
// reads the nonce from the Content-Security-Policy request header and adds it
// to its own inline scripts, so every page must render dynamically (they all
// do: the root layout reads the viewer's session).
//
// What each allowance is for, checked against the code:
// - fonts.googleapis.com / fonts.gstatic.com: the web fonts linked in app/layout.tsx.
// - style 'unsafe-inline': React renders style={...} as inline attributes
//   (charts, price slider, today view). Styles cannot run code.
// - connect 'self': the browser only calls this app (/api/ai/*, server
//   actions, Vercel Analytics and Speed Insights at /_vercel/*). Supabase and
//   the Claude API are reached from the server only.
// - Development: React needs eval for its debug stacks, hot reload uses a
//   websocket, and Vercel Analytics loads its debug script from va.vercel-scripts.com.
// - Preview deployments: Vercel injects its toolbar from vercel.live.

export interface CspOptions {
  nonce: string;
  /** NODE_ENV === "development" */
  dev?: boolean;
  /** VERCEL_ENV === "preview" */
  preview?: boolean;
}

const VERCEL_TOOLBAR = "https://vercel.live";

export function buildCsp({ nonce, dev = false, preview = false }: CspOptions): string {
  const toolbar = preview ? [VERCEL_TOOLBAR] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      ...(dev ? ["'unsafe-eval'", "https://va.vercel-scripts.com"] : []),
      ...toolbar,
    ],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", ...toolbar],
    "font-src": ["'self'", "https://fonts.gstatic.com", ...(preview ? [VERCEL_TOOLBAR, "https://assets.vercel.com"] : [])],
    "img-src": ["'self'", "data:", "blob:", ...(preview ? [VERCEL_TOOLBAR, "https://vercel.com"] : [])],
    "connect-src": ["'self'", ...(dev ? ["ws:"] : []), ...(preview ? [VERCEL_TOOLBAR, "wss://ws-us3.pusher.com"] : [])],
    "frame-src": preview ? [VERCEL_TOOLBAR] : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!dev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** A fresh, unguessable nonce for one response (128 random bits, base64). */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** The policy for this request, from the runtime environment. */
export function cspForRequest(nonce: string): string {
  return buildCsp({
    nonce,
    dev: process.env.NODE_ENV === "development",
    preview: process.env.VERCEL_ENV === "preview",
  });
}
