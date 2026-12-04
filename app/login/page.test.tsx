import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";

// The login page must not promise that a visitor's browser data moves to the
// account: only what is saved after signing in is stored there.

const getUser = vi.fn(async () => ({ data: { user: null as { email?: string } | null } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));

const { default: LoginPage } = await import("./page");

async function render(params: { [key: string]: string } = {}) {
  return renderToString(await LoginPage({ searchParams: Promise.resolve(params) }));
}

const SAVED_AFTER = "로그인한 뒤 저장한 우리 회사 프로필과 관심 공고는 계정에 보관되어 다른 기기에서도 이어집니다.";
const NOT_MOVED = "로그인 전에 이 브라우저에 저장한 값은 계정으로 옮겨지지 않고 이 브라우저에만 남습니다.";
const OLD_CLAIM = "로그인하면 우리 회사 프로필과 관심 공고가 계정에 저장되어";

function configure() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
}

afterEach(() => {
  vi.unstubAllEnvs();
  getUser.mockClear();
});

describe("login page copy", () => {
  it("says only what is saved after signing in goes to the account, on the sign-in form", async () => {
    configure();
    const html = await render({ next: "/bids/R26BK01234567-000" });
    expect(html).toContain(SAVED_AFTER);
    expect(html).toContain(NOT_MOVED);
    expect(html).not.toContain(OLD_CLAIM);
    // The form posts the page to return to.
    expect(html).toContain('name="next" value="/bids/R26BK01234567-000"');
  });

  it("says the same while sign-ups are invitation only", async () => {
    configure();
    vi.stubEnv("BIDPILOT_SIGNUPS", "closed");
    const html = await render();
    expect(html).toContain("초대받은 이메일 주소로만 로그인할 수 있어요");
    expect(html).toContain(NOT_MOVED);
    expect(html).not.toContain(OLD_CLAIM);
  });

  it("says the same where sign-in is not set up", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const html = await render();
    expect(html).toContain("이 환경에는 로그인이 아직 설정되어 있지 않아요");
    expect(html).toContain(NOT_MOVED);
    expect(html).not.toContain(OLD_CLAIM);
  });

  it("offers the way back to the page in ?next= when already signed in", async () => {
    configure();
    getUser.mockResolvedValueOnce({ data: { user: { email: "a@example.com" } } });
    const html = await render({ next: "/watchlist" });
    expect(html).toContain('href="/watchlist"');
    expect(html).toContain("보던 화면으로 돌아가기");
  });
});
