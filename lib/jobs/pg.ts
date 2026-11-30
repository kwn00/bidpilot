// Small helpers for the scheduled jobs' database calls. Pure: no I/O.
//
// The owner applies migrations by hand, so a job can meet a database where
// the newest migration (0004: job_claims, bids_current, prune_closed_raw, the
// 'warning' run status, one 'running' run row per job and track) is not
// applied yet. These helpers recognise those errors so the jobs can log once
// and keep working.

export interface PgErrorLike {
  code?: string;
  message?: string;
}

/** A table or view that does not exist (PostgREST PGRST205 / Postgres 42P01). */
export function isMissingRelation(error: PgErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  return /could not find the table|relation .* does not exist/i.test(error.message ?? "");
}

/** A SQL function that does not exist (PostgREST PGRST202 / Postgres 42883). */
export function isMissingFunction(error: PgErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST202" || error.code === "42883") return true;
  return /could not find the function|function .* does not exist/i.test(error.message ?? "");
}

/** A CHECK constraint rejected the row (Postgres 23514), e.g. status 'warning' before 0004. */
export function isCheckViolation(error: PgErrorLike | null | undefined): boolean {
  return Boolean(error && (error.code === "23514" || /violates check constraint/i.test(error.message ?? "")));
}

/**
 * A unique index rejected the row (Postgres 23505), e.g. a second 'running'
 * collection_runs row for the same job and track (0004 collection_runs_one_running_idx).
 */
export function isUniqueViolation(error: PgErrorLike | null | undefined): boolean {
  return Boolean(error && (error.code === "23505" || /duplicate key value violates unique constraint/i.test(error.message ?? "")));
}

const logged = new Set<string>();

/** Log `line` the first time `key` is seen in this process (warm function instances reuse it). */
export function logOnce(key: string, line: string, log: (line: string) => void = (l) => console.warn(l)): void {
  if (logged.has(key)) return;
  logged.add(key);
  log(line);
}

/** For tests: forget which keys were logged. */
export function resetLogOnce(): void {
  logged.clear();
}
