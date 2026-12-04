import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Info, LogIn, LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { publicSupabaseEnv } from "@/lib/supabase/env";
import { safeNextPath } from "@/lib/supabase/redirect";
import { LoginForm } from "./LoginForm";
import { signupsOpen } from "./signups";
import styles from "./login.module.css";

// 로그인: a 6-digit code sent by email (Supabase Auth OTP). Signing in is optional: every page
// works for visitors. Signed in, the profile and watchlist are read from and
// saved to the account (components/workspace.tsx), so they follow the viewer to
// other devices. What a visitor saved in this browser before signing in is not
// copied to the account: it stays in this browser and shows again after
// signing out. In-app links arrive here with ?next= (lib/supabase/redirect.ts
// loginHref), and signing in returns there.

export const metadata: Metadata = {
  title: "로그인",
  robots: { index: false, follow: false },
};

/** What signing in does to the profile and watchlist: only what is saved afterwards goes to the account. */
const ACCOUNT_NOTE =
  "로그인한 뒤 저장한 우리 회사 프로필과 관심 공고는 계정에 보관되어 다른 기기에서도 이어집니다. 로그인 전에 이 브라우저에 저장한 값은 계정으로 옮겨지지 않고 이 브라우저에만 남습니다.";

const LINK_ERROR = "로그인 링크가 만료됐거나 이미 사용됐어요. 새 코드를 받아 메일에 있는 6자리 숫자로 로그인해 주세요.";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The signed-in viewer's email, or null. Never throws: a lookup failure shows the form. */
async function signedInEmail(): Promise<string | null> {
  try {
    const supabase = await createClient();
    if (!supabase) return null;
    const { data } = await supabase.auth.getUser();
    return data.user ? (data.user.email ?? "") : null;
  } catch (err) {
    unstable_rethrow(err);
    return null;
  }
}

function Head({ lede }: { lede: string }) {
  return (
    <header className="page__head">
      <p className="eyebrow">
        <LogIn aria-hidden="true" size={14} /> 로그인
      </p>
      <h1 className="page__title">비밀번호 없이 이메일로 로그인합니다</h1>
      <p className="page__lede">{lede}</p>
    </header>
  );
}

function WithoutSignIn() {
  return (
    <section className={styles.aside} aria-labelledby="login-without">
      <h2 id="login-without">로그인하지 않아도 쓸 수 있습니다</h2>
      <p>
        공고 판정, 가격 도구, 품의서는 로그인 없이 모두 쓸 수 있습니다. 로그인하지 않으면 우리 회사 프로필과 관심 공고는 이
        브라우저에만 저장됩니다.{" "}
        <Link href="/" className="link">
          오늘 공고 보기
        </Link>
      </p>
    </section>
  );
}

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNextPath(one(params.next));

  if (!publicSupabaseEnv()) {
    return (
      <div className="page">
        <Head lede={ACCOUNT_NOTE} />
        <div className={styles.wrap}>
          <p className="callout" role="note">
            <Info aria-hidden="true" size={16} />
            <span>이 환경에는 로그인이 아직 설정되어 있지 않아요. 지금은 데모 화면을 로그인 없이 쓸 수 있어요.</span>
          </p>
          <WithoutSignIn />
        </div>
      </div>
    );
  }

  const email = await signedInEmail();
  if (email !== null) {
    return (
      <div className="page">
        <Head lede="이 브라우저는 이미 로그인되어 있습니다. 우리 회사 프로필과 관심 공고는 계정에 저장됩니다." />
        <div className={`${styles.wrap} ${styles.card}`}>
          <p>
            {email ? (
              <>
                <span className={styles.address}>{email}</span> 계정으로 로그인했어요.
              </>
            ) : (
              "로그인했어요."
            )}
          </p>
          <div className={styles.row}>
            <Link href={next} className="btn btn--accent">
              {next === "/" ? "오늘 공고로 가기" : "보던 화면으로 돌아가기"}
            </Link>
            <form action="/auth/signout" method="post">
              <button type="submit" className="btn btn--ghost">
                <LogOut aria-hidden="true" size={16} /> 로그아웃
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  const inviteOnly = !signupsOpen();
  return (
    <div className="page">
      <Head
        lede={
          inviteOnly
            ? `지금은 초대받은 이메일 주소로만 로그인할 수 있어요. 초대가 필요하면 관리자에게 요청해 주세요. ${ACCOUNT_NOTE}`
            : `메일로 받은 6자리 코드를 입력하면 로그인됩니다. 비밀번호는 필요 없습니다. ${ACCOUNT_NOTE}`
        }
      />
      <div className={styles.wrap}>
        <LoginForm next={next} initialError={one(params.error) === "link" ? LINK_ERROR : undefined} inviteOnly={inviteOnly} />
        <WithoutSignIn />
      </div>
    </div>
  );
}
