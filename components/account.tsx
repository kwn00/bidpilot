"use client";

import Link from "next/link";
import { LogIn, LogOut } from "lucide-react";
import { useAppInfo } from "./app-context";
import { useWorkspace } from "./workspace";

/** "로그인하면 프로필과 관심 공고가 저장돼요" for visitors, when sign-in is available at all. */
export function SignInHint({ className = "" }: { className?: string }) {
  const { authAvailable } = useAppInfo();
  const { signedIn } = useWorkspace();
  if (signedIn || !authAvailable) return null;
  return (
    <p className={`signin-hint ${className}`.trim()}>
      <LogIn aria-hidden="true" size={14} />
      <Link href="/login" className="link">
        로그인하면 프로필과 관심 공고가 저장돼요
      </Link>
    </p>
  );
}

/** The signed-in email and a sign-out button (POST /auth/signout). */
export function AccountLine({ className = "" }: { className?: string }) {
  const { email } = useAppInfo();
  const { signedIn } = useWorkspace();
  if (!signedIn) return null;
  return (
    <form action="/auth/signout" method="post" className={`account ${className}`.trim()}>
      <span className="account__email" title={email ?? undefined}>
        {email ?? "로그인됨"}
      </span>
      <button type="submit" className="account__out">
        <LogOut aria-hidden="true" size={14} /> 로그아웃
      </button>
    </form>
  );
}
