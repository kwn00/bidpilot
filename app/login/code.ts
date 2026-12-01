// Kept out of actions.ts: a "use server" module may export async functions only.

/**
 * The digits of a typed or pasted code: full-width digits (Korean IME) become
 * ASCII, and spaces, dashes and invisible characters between groups go.
 */
export function normalizeCode(raw: string): string {
  return raw.normalize("NFKC").replace(/[\s\u00ad\u200b-\u200d\u2060\u2010-\u2015\u2212-]/g, "");
}
