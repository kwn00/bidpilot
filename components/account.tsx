"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { LogIn, LogOut } from "lucide-react";
import { loginHref } from "@/lib/supabase/redirect";
import { useAppInfo } from "./app-context";
import { useWorkspace } from "./workspace";

/**
 * A link to /login that returns to this page after signing in: ?next= holds
 * the current path and query (lib/supabase/redirect.ts loginHref). Every page
 * renders per request (the root layout awaits connection()), so the search
 * params are known on the server too and no Suspense boundary is needed.
 */
export function LoginLink({ className, children }: { className?: string; children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    <Link href={loginHref(pathname, searchParams?.toString())} className={className}>
      {children}
    </Link>
  );
}

/**
 * "로그인하면 프로필과 관심 공고를 계정에 저장할 수 있어요" for visitors, when
 * sign-in is available at all. It speaks of saving from now on: what the
 * visitor saved in this browser is not moved to the account on sign-in.
 */
export function SignInHint({ className = "" }: { className?: string }) {
  const { authAvailable } = useAppInfo();
  const { signedIn } = useWorkspace();
  if (signedIn || !authAvailable) return null;
  return (
    <p className={`signin-hint ${className}`.trim()}>
      <LogIn aria-hidden="true" size={14} />
      <LoginLink className="link">로그인하면 프로필과 관심 공고를 계정에 저장할 수 있어요</LoginLink>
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
