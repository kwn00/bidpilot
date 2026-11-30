// The one rule for notice ids, shared by the collector (which only stores ids
// that pass), the server actions and the Claude routes (which reject the rest).
// Collected ids are `${공고번호}-${차수}`, e.g. "R26BK01234567-000"; demo ids are "b01".

export const BID_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,99}$/;

export function isBidId(value: unknown): value is string {
  return typeof value === "string" && BID_ID_PATTERN.test(value);
}
