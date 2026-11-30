// The one rule for notice ids, shared by the collector (which only stores ids
// that pass), the server actions and the Claude routes (which reject the rest).
// Collected ids are `${공고번호}-${차수}`, e.g. "R26BK01234567-000"; demo ids are "b01".

export const BID_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,99}$/;

export function isBidId(value: unknown): value is string {
  return typeof value === "string" && BID_ID_PATTERN.test(value);
}

/**
 * Whether an id has the shape of a demo notice id ("b01"). Collected ids always
 * hold a "-" before the 차수, so they never match. A cheap check for the
 * browser, where the demo data set (lib/demo) must not be bundled;
 * the server's isDemoBidId (lib/demo) checks the set itself.
 */
export function hasDemoBidIdShape(id: string): boolean {
  return /^b\d{1,4}$/.test(id);
}
