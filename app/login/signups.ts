import "server-only";

// BIDPILOT_SIGNUPS: whether asking for a sign-in code may create a new account.
//   open (default, or unset): any address can sign up.
//   closed: only addresses that already have an account (invited in the
//           Supabase dashboard) get a link. Any other value also means closed,
//           so a typo never opens sign-ups by accident; it is logged once.

let invalidLogged = false;

export function signupsOpen(env: { [key: string]: string | undefined } = process.env): boolean {
  const v = env.BIDPILOT_SIGNUPS?.trim().toLowerCase() ?? "";
  if (v === "" || v === "open") return true;
  if (v !== "closed" && !invalidLogged) {
    invalidLogged = true;
    console.warn("[auth] BIDPILOT_SIGNUPS is neither 'open' nor 'closed'; treating it as 'closed'");
  }
  return false;
}
