import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

// POST /auth/signout (the 로그아웃 form in components/account.tsx): ends this
// device's session and goes home. GET is not handled (405), so a link or an
// image tag cannot sign anyone out.

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  // A cross-site form post would carry another Origin. The session cookies are
  // SameSite=Lax, so it could not sign anyone out anyway; refuse it outright.
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) {
    return new NextResponse(null, { status: 403 });
  }

  const supabase = await createClient();
  if (supabase) {
    // scope "local": other devices stay signed in. The cookies are cleared even
    // when the Auth server cannot be reached.
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) console.warn("[auth] sign-out:", error.code ?? error.name);
  }

  revalidatePath("/", "layout");
  const res = NextResponse.redirect(new URL("/", request.nextUrl.origin), { status: 303 });
  res.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
  return res;
}
