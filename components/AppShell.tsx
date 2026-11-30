"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bookmark, Building2, LayoutList, Radar } from "lucide-react";
import type { Profile } from "@/lib/domain/types";
import { longToday } from "@/lib/domain/format";
import { AppInfoProvider, ToastProvider, collectedLabel, useAppInfo, type AppInfo } from "./app-context";
import { WorkspaceProvider, useWorkspace, type WorkspaceInit } from "./workspace";
import { AccountLine, SignInHint } from "./account";
import { companyInitial } from "./labels";

// The app chrome around every page: skip link, sidebar (desktop), icon rail
// (laptop/tablet), top bar and tab bar (phone), footer and toasts. Pages stay
// Server Components and arrive here as children.

const NAV = [
  { href: "/", label: "오늘 공고", short: "오늘 공고", icon: LayoutList },
  { href: "/prespecs", label: "사전규격", short: "사전규격", icon: Radar },
  { href: "/watchlist", label: "관심 공고", short: "관심 공고", icon: Bookmark },
  { href: "/company", label: "회사 프로필", short: "프로필", icon: Building2 },
] as const;

type NavHref = (typeof NAV)[number]["href"];

/** The nav item a path belongs to; a notice detail belongs to 오늘 공고. */
function activeNav(pathname: string): NavHref | null {
  if (pathname === "/" || pathname.startsWith("/bids/")) return "/";
  for (const n of NAV) if (n.href !== "/" && (pathname === n.href || pathname.startsWith(`${n.href}/`))) return n.href;
  return null;
}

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

function Chrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { mode, collectedAt } = useAppInfo();
  const { profile, customized, watchlist } = useWorkspace();
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  const current = activeNav(pathname);
  const watchCount = watchlist.length;
  const initial = companyInitial(profile.companyName);
  const companyName = profile.companyName || "회사 이름 없음";

  // After a navigation, move focus to the new page's heading so keyboard and
  // screen-reader users start at the top of the new content. Next.js already
  // handles scrolling.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const h = mainRef.current?.querySelector<HTMLElement>("h1");
      if (!h) return;
      if (!h.hasAttribute("tabindex")) h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pathname]);

  return (
    <div className="app">
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        본문으로 건너뛰기
      </a>

      <header className="topbar">
        <Logo />
        <span className="topbar__date">{longToday()}</span>
        <Link href="/company" className="topbar__company" aria-label={`회사 프로필: ${companyName}`}>
          <span className="avatar" aria-hidden="true">
            {initial}
          </span>
        </Link>
      </header>

      <nav className="sidebar" aria-label="주 메뉴">
        <Logo />
        <ul className="nav">
          {NAV.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link href={href} className="nav__link" aria-current={current === href ? "page" : undefined}>
                <Icon aria-hidden="true" size={20} />
                <span className="nav__label">{label}</span>
                {href === "/watchlist" && watchCount > 0 && (
                  <span className="nav__count num">
                    <span className="sr-only">, </span>
                    {watchCount}
                    <span className="sr-only">건</span>
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
        <div className="sidebar__foot">
          <Link href="/company" className="sidebar__company">
            <span className="avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="sidebar__company-text">
              <span className="sidebar__company-name">{companyName}</span>
              <span className="sidebar__company-meta">{customized ? "우리 회사 프로필" : "데모 회사"}</span>
            </span>
          </Link>
          <SignInHint className="sidebar__extra" />
          <AccountLine className="sidebar__extra" />
        </div>
      </nav>

      <main id="main" className="main" ref={mainRef} tabIndex={-1}>
        {children}
        <footer className="footer">
          <p>
            입찰파일럿의 판정은 참고 자료이며 법률 자문을 대신하지 않습니다. 참여 전 공고 원문과 첨부 문서를 확인하세요.
          </p>
          {mode === "demo" ? (
            // Only what is marked: a live notice can still open while the
            // feed shows demo notices, and it is labelled 실데이터.
            <p>가상 데이터로 표시된 공고와 그 기관, 업체 이름은 모두 지어낸 데모 데이터입니다.</p>
          ) : (
            <p>
              출처: 조달청 나라장터(공공데이터포털).{" "}
              {collectedAt ? (
                <>
                  마지막 수집 <time dateTime={collectedAt}>{collectedLabel(collectedAt)}</time>. 원문과 다를 수 있으니 투찰 전에 공고를
                  확인하세요.
                </>
              ) : (
                "원문과 다를 수 있으니 투찰 전에 공고를 확인하세요."
              )}
            </p>
          )}
        </footer>
      </main>

      <nav className="tabbar" aria-label="주 메뉴">
        {NAV.map(({ href, short, icon: Icon }) => (
          <Link key={href} href={href} className="tabbar__link" aria-current={current === href ? "page" : undefined}>
            <Icon aria-hidden="true" size={21} />
            <span>{short}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

export function AppShell({
  info,
  workspace,
  demoProfile,
  userId,
  children,
}: {
  info: AppInfo;
  workspace: WorkspaceInit;
  demoProfile: Profile;
  userId: string | null;
  children: ReactNode;
}) {
  return (
    <AppInfoProvider value={info}>
      <ToastProvider>
        {/* A different viewer is a different workspace: remount on sign-in or sign-out. */}
        <WorkspaceProvider
          key={userId ?? "visitor"}
          init={workspace}
          demoProfile={demoProfile}
          signedIn={userId !== null}
          mode={info.mode}
          // authAvailable is supabaseConfigured(): saved live ids can be looked up.
          liveAvailable={info.authAvailable}
        >
          <Chrome>{children}</Chrome>
        </WorkspaceProvider>
      </ToastProvider>
    </AppInfoProvider>
  );
}
