import type { NextConfig } from "next";

// Security headers on every response. Vercel already sends
// Strict-Transport-Security on its domains, so it is not repeated here.
// A Content-Security-Policy is not set yet: Next.js inline scripts need a
// per-request nonce (proxy.ts), which is a separate change.
export const SECURITY_HEADERS = [
  // No other site may show these pages in a frame (clickjacking on /login, /company).
  { key: "X-Frame-Options", value: "DENY" },
  // Browsers must not guess a different content type (e.g. run a text file as script).
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Other sites see only our origin, never paths such as /login?next=… or /bids/….
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Browser features the app never uses stay off.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  // A page opened from another site cannot reach back into this window.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
] as const;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: [...SECURITY_HEADERS] }];
  },
};

export default nextConfig;
