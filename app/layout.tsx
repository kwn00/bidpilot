import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Bookmark, Building2, LayoutList, Radar } from "lucide-react";
import { getDataSource } from "@/lib/data";
import { longToday } from "@/lib/domain/format";
import "./globals.css";

// Minimal app shell (foundation). The UI agent replaces the navigation with
// the ported client components (active state, toasts, focus on navigation).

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

const NAV = [
  { href: "/", label: "오늘 공고", short: "오늘 공고", icon: LayoutList },
  { href: "/prespecs", label: "사전규격", short: "사전규격", icon: Radar },
  { href: "/watchlist", label: "관심 공고", short: "관심 공고", icon: Bookmark },
  { href: "/company", label: "회사 프로필", short: "프로필", icon: Building2 },
] as const;

function Logo() {
  return (
    <Link href="/" className="logo" aria-label="입찰파일럿 홈">
      <svg viewBox="0 0 32 32" aria-hidden="true" className="logo__mark">
        <rect x="1.5" y="1.5" width="29" height="29" rx="9" className="logo__bg" />
        <path d="M10 17.5l4 4 8.5-10" className="logo__check" />
        <circle cx="23.5" cy="9" r="2.2" className="logo__dot" />
      </svg>
      <span className="logo__word">
        입찰<span>파일럿</span>
      </span>
    </Link>
  );
}

const initial = (name: string) => name.replace(/[㈜()\s]/g, "").slice(0, 1);

export default async function RootLayout({ children }: { children: ReactNode }) {
  const ds = await getDataSource();
  const { profile, customized } = await ds.getProfile();

  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href={FONTS_CSS} />
      </head>
      <body>
        <div className="app">
          <a href="#main" className="skip-link">
            본문으로 건너뛰기
          </a>

          <header className="topbar">
            <Logo />
            <span className="topbar__date">{longToday()}</span>
            <Link href="/company" className="topbar__company" aria-label={`회사 프로필: ${profile.companyName}`}>
              <span className="avatar" aria-hidden="true">
                {initial(profile.companyName)}
              </span>
            </Link>
          </header>

          <nav className="sidebar" aria-label="주 메뉴">
            <Logo />
            <ul className="nav">
              {NAV.map(({ href, label, icon: Icon }) => (
                <li key={href}>
                  <Link href={href} className="nav__link">
                    <Icon aria-hidden="true" size={20} />
                    <span className="nav__label">{label}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/company" className="sidebar__company">
              <span className="avatar" aria-hidden="true">
                {initial(profile.companyName)}
              </span>
              <span className="sidebar__company-text">
                <span className="sidebar__company-name">{profile.companyName}</span>
                <span className="sidebar__company-meta">{customized ? "내 프로필" : "데모 회사"}</span>
              </span>
            </Link>
          </nav>

          <main id="main" className="main" tabIndex={-1}>
            {children}
            <footer className="footer">
              <p>
                입찰파일럿의 판정은 참고 자료이며 법률 자문을 대신하지 않습니다. 참여 전 공고 원문과 첨부 문서를 확인하세요.
              </p>
              {ds.mode === "demo" ? (
                <p>이 화면의 공고, 기관, 업체 이름은 모두 가상의 데모 데이터입니다.</p>
              ) : (
                <p>공고 정보는 조달청 나라장터 공공데이터포털 OpenAPI에서 수집합니다.</p>
              )}
            </footer>
          </main>

          <nav className="tabbar" aria-label="주 메뉴">
            {NAV.map(({ href, short, icon: Icon }) => (
              <Link key={href} href={href} className="tabbar__link">
                <Icon aria-hidden="true" size={21} />
                <span>{short}</span>
              </Link>
            ))}
          </nav>
        </div>
      </body>
    </html>
  );
}
