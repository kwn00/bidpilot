import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bookmark, Building2, LayoutList, Radar } from "lucide-react";
import { DEMO_BIDS } from "./data/demo";
import { matchEvery, matchBid } from "./engine/match";
import { useRoute, type Route } from "./platform/router";
import { useWorkspace } from "./platform/workspace";
import { Today } from "./views/Today";
import { BidDetail } from "./views/BidDetail";
import { Prespecs, Watchlist } from "./views/Lists";
import { Company } from "./views/Company";
import { longToday } from "./engine/format";

const NAV: { name: Route["name"]; label: string; icon: typeof LayoutList }[] = [
  { name: "today", label: "오늘 공고", icon: LayoutList },
  { name: "prespec", label: "사전규격", icon: Radar },
  { name: "watch", label: "관심 공고", icon: Bookmark },
  { name: "company", label: "회사 프로필", icon: Building2 },
];

function Logo() {
  return (
    <a href="#today" className="logo" aria-label="입찰파일럿 홈">
      <svg viewBox="0 0 32 32" aria-hidden="true" className="logo__mark">
        <rect x="1.5" y="1.5" width="29" height="29" rx="9" className="logo__bg" />
        <path d="M10 17.5l4 4 8.5-10" className="logo__check" />
        <circle cx="23.5" cy="9" r="2.2" className="logo__dot" />
      </svg>
      <span className="logo__word">
        입찰<span>파일럿</span>
      </span>
    </a>
  );
}

/** Last-resort guard: a render error shows a recovery screen, not a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="crash">
        <h1 className="page__title">화면을 그리는 중 문제가 생겼어요</h1>
        <p className="page__lede">저장된 프로필이 이 버전과 맞지 않을 수 있어요. 데모 데이터로 다시 시작하면 대부분 해결됩니다.</p>
        <button
          type="button"
          className="btn btn--accent"
          onClick={() => {
            try {
              localStorage.removeItem("bidpilot.workspace.v1");
            } catch {
              /* storage blocked: nothing to clear */
            }
            location.hash = "#today";
            location.reload();
          }}
        >
          데모 데이터로 다시 시작
        </button>
      </div>
    );
  }
}

export function App() {
  const route = useRoute();
  const { ws, mode, save, toggleWatch, resetDemo } = useWorkspace();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>();
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const every = useMemo(() => matchEvery(DEMO_BIDS, ws.profile), [ws.profile]);
  const matches = useMemo(() => every.filter((m) => !m.excludedBy), [every]);
  const hiddenCount = every.length - matches.length;
  const watchCount = ws.watchlist.filter((id) => DEMO_BIDS.some((b) => b.id === id)).length;
  const onToggleWatch = useCallback(
    (id: string) => notify(toggleWatch(id) ? "관심 공고에 담았어요." : "관심 공고에서 뺐어요."),
    [toggleWatch, notify],
  );

  // On navigation: scroll to top and move focus to the new page's heading.
  const routeKey = route.name === "bid" ? `bid-${route.id}` : route.name;
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    window.scrollTo({ top: 0 });
    const h = mainRef.current?.querySelector<HTMLElement>("h1");
    if (h) {
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }
  }, [routeKey]);

  useEffect(() => {
    document.documentElement.lang = "ko";
  }, []);

  let view: JSX.Element;
  if (route.name === "bid") {
    const bid = DEMO_BIDS.find((b) => b.id === route.id);
    view = bid ? (
      <BidDetail
        key={bid.id}
        match={matchBid(bid, ws.profile)}
        profile={ws.profile}
        watched={ws.watchlist.includes(bid.id)}
        onToggleWatch={onToggleWatch}
        notify={notify}
      />
    ) : (
      <div className="page">
        <h1 className="page__title">공고를 찾을 수 없어요</h1>
        <p className="page__lede">
          주소가 바뀌었거나 마감된 공고예요.{" "}
          <a className="link" href="#today">
            오늘 공고로 돌아가기
          </a>
        </p>
      </div>
    );
  } else if (route.name === "prespec") {
    view = <Prespecs />;
  } else if (route.name === "watch") {
    view = <Watchlist matches={every} watchlist={ws.watchlist} onToggleWatch={onToggleWatch} companyName={ws.profile.companyName} />;
  } else if (route.name === "company") {
    view = <Company ws={ws} mode={mode} onSave={save} onReset={resetDemo} notify={notify} />;
  } else {
    view = (
      <Today
        matches={matches}
        hiddenCount={hiddenCount}
        watchlist={ws.watchlist}
        onToggleWatch={onToggleWatch}
        companyName={ws.profile.companyName}
      />
    );
  }

  const activeNav = route.name === "bid" ? "today" : route.name;

  return (
    <div className="app">
      <a href="#main" className="skip-link" onClick={(e) => {
        e.preventDefault();
        mainRef.current?.focus();
      }}>
        본문으로 건너뛰기
      </a>

      <header className="topbar">
        <Logo />
        <span className="topbar__date">{longToday()}</span>
        <a href="#company" className="topbar__company" aria-label={`회사 프로필: ${ws.profile.companyName}`}>
          <span className="avatar" aria-hidden="true">
            {ws.profile.companyName.replace(/[㈜()\s]/g, "").slice(0, 1)}
          </span>
        </a>
      </header>

      <nav className="sidebar" aria-label="주 메뉴">
        <Logo />
        <ul className="nav">
          {NAV.map(({ name, label, icon: Icon }) => (
            <li key={name}>
              <a href={`#${name}`} className="nav__link" aria-current={activeNav === name ? "page" : undefined}>
                <Icon aria-hidden="true" size={20} />
                <span className="nav__label">{label}</span>
                {name === "watch" && watchCount > 0 && (
                  <span className="nav__count num">
                    <span className="sr-only">, </span>
                    {watchCount}
                    <span className="sr-only">건</span>
                  </span>
                )}
              </a>
            </li>
          ))}
        </ul>
        <a href="#company" className="sidebar__company">
          <span className="avatar" aria-hidden="true">
            {ws.profile.companyName.replace(/[㈜()\s]/g, "").slice(0, 1)}
          </span>
          <span className="sidebar__company-text">
            <span className="sidebar__company-name">{ws.profile.companyName}</span>
            <span className="sidebar__company-meta">{ws.customized ? "내 프로필" : "데모 회사"}</span>
          </span>
        </a>
      </nav>

      <main id="main" className="main" ref={mainRef} tabIndex={-1}>
        {view}
        <footer className="footer">
          <p>
            입찰파일럿의 판정은 참고 자료이며 법률 자문을 대신하지 않습니다. 참여 전 공고 원문과 첨부 문서를 확인하세요.
          </p>
          <p>이 화면의 공고, 기관, 업체 이름은 모두 가상의 데모 데이터입니다.</p>
        </footer>
      </main>

      <nav className="tabbar" aria-label="주 메뉴">
        {NAV.map(({ name, label, icon: Icon }) => (
          <a key={name} href={`#${name}`} className="tabbar__link" aria-current={activeNav === name ? "page" : undefined}>
            <Icon aria-hidden="true" size={21} />
            <span>{label.replace("회사 ", "")}</span>
          </a>
        ))}
      </nav>

      <div className="toast-region" role="status" aria-live="polite">
        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}
