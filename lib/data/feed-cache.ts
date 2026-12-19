// One read of the open notice list, shared by every request this server
// instance handles for FEED_TTL_MS.
//
// The list is public (the same rows for every viewer), but reading it builds
// about a thousand notices with their requirements from the bids_current view.
// Each page view used to read it on its own; a burst of visits (right after a
// deploy, for example) ran that read many times at once on the database, and
// some ran past the `anon` statement timeout (3 s), so the first screen showed
// an error. Now concurrent requests wait for the one read in flight, and later
// ones reuse its rows until they are FEED_TTL_MS old.
//
// - A failed read is not kept: the next request reads again.
// - A result `keep` rejects (e.g. "the view does not exist yet") is not kept either.
// - Callers still drop notices that closed since the read (openBids(rows, now)),
//   so a cached row never shows a notice past its deadline.

/** How long a read is reused. New notices show up at most this much later. */
export const FEED_TTL_MS = 60_000;

interface Entry {
  key: string;
  at: number;
  value: Promise<unknown>;
}

let entry: Entry | null = null;

/**
 * The value of `load()` for `key`, read at most once per FEED_TTL_MS and shared
 * by concurrent callers. `keep(value)` false: return it but do not reuse it.
 */
export function sharedFeed<T>(key: string, load: () => Promise<T>, keep: (value: T) => boolean = () => true, now: number = Date.now()): Promise<T> {
  if (entry && entry.key === key && now - entry.at < FEED_TTL_MS) return entry.value as Promise<T>;
  const mine: Entry = { key, at: now, value: Promise.resolve().then(load) };
  entry = mine;
  const drop = () => {
    if (entry === mine) entry = null;
  };
  mine.value.then((v) => {
    if (!keep(v as T)) drop();
  }, drop);
  return mine.value as Promise<T>;
}

/** Forget the shared read (tests, or after a write that must show at once). */
export function clearSharedFeed(): void {
  entry = null;
}
