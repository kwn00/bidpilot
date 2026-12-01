import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import { getDataSource, supabaseConfigured } from "@/lib/data";
import type { Viewer } from "@/lib/data/source";
import { demoProfile } from "@/lib/demo";
import { AppShell } from "@/components/AppShell";
import { WebAnalytics } from "@/components/WebAnalytics";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "입찰파일럿", template: "%s · 입찰파일럿" },
  description: "나라장터 SW 공고의 참가자격을 우리 회사 프로필과 하나씩 대조해 참여가능, 확인필요, 참여불가로 판정합니다.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#121827" },
  ],
};

// Loaded with <link> like the prototype: next/font needs network at build time.
const FONTS_CSS =
  "https://fonts.googleapis.com/css2?family=Hahmlet:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans+KR:wght@400;500;600;700&display=swap";

/** A failing viewer/profile lookup must not take the whole app down: fall back and log the reason only. */
async function orFallback<T>(what: string, p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch (err) {
    unstable_rethrow(err);
    console.error(`[layout] ${what} unavailable:`, err instanceof Error ? err.message : String(err));
    return fallback;
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const ds = await getDataSource();
  const demo = demoProfile();
  const [viewer, { profile, customized }, watchlist, collectedAt] = await Promise.all([
    orFallback<Viewer>("viewer", ds.getViewer(), { userId: null, email: null }),
    orFallback("profile", ds.getProfile(), { profile: demo, customized: false }),
    orFallback("watchlist", ds.getWatchlist(), [] as string[]),
    orFallback("last collection time", ds.lastCollectedAt(), null),
  ]);

  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href={FONTS_CSS} />
      </head>
      <body>
        <AppShell
          info={{
            mode: ds.mode,
            collectedAt,
            authAvailable: supabaseConfigured(),
            // Presence only; the key itself never leaves the server.
            aiConfigured: Boolean(process.env.ANTHROPIC_API_KEY),
            email: viewer.email,
          }}
          workspace={{ profile, customized, watchlist }}
          demoProfile={demo}
          userId={viewer.userId}
        >
          {children}
        </AppShell>
        <WebAnalytics />
      </body>
    </html>
  );
}
