import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { demoProfile } from "@/lib/demo";
import type { AppInfo } from "./app-context";

vi.mock("next/navigation", () => ({ usePathname: () => "/watchlist", useSearchParams: () => new URLSearchParams() }));

const { AppShell } = await import("./AppShell");

const profile = demoProfile(new Date("2026-12-01T01:00:00Z"));

function shell(mode: AppInfo["mode"]) {
  return renderToString(
    <AppShell
      info={{ mode, collectedAt: mode === "live" ? "2026-12-01T00:10:00Z" : null, authAvailable: true, aiConfigured: false, email: null }}
      workspace={{ profile, customized: false, watchlist: [] }}
      demoProfile={profile}
      userId={null}
    >
      <h1>본문</h1>
    </AppShell>,
  );
}

describe("AppShell footer", () => {
  it("calls only the notices marked 가상 데이터 fictional, since a live notice can still open in demo mode", () => {
    const html = shell("demo");
    expect(html).toContain("가상 데이터로 표시된 공고와 그 기관, 업체 이름은 모두 지어낸 데모 데이터입니다.");
    expect(html).not.toContain("이 화면의 공고");
  });

  it("names the source and the last collection in live mode", () => {
    const html = shell("live");
    expect(html).toContain("출처: 조달청 나라장터");
    expect(html).not.toContain("데모 데이터입니다");
  });
});

describe("AppShell sidebar", () => {
  it("sends a visitor to /login with the current page, so signing in returns there", () => {
    expect(shell("live")).toContain('href="/login?next=%2Fwatchlist"');
  });
});
