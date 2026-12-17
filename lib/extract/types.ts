// Shared types for attachment extraction. Pure types only.

import type { ExtractionMeta } from "../db/types";

/**
 * Document formats we can read. `zip` is an archive whose PDF / HWP / HWPX /
 * DOCX files were read (see parseArchive in parse.ts).
 */
export type DocKind = "pdf" | "hwpx" | "hwp" | "docx" | "zip";

/**
 * What happened to one attachment.
 * - `ok`: text extracted
 * - `skipped`: not downloaded (not selected, or a format we never read, like .xlsx or .7z)
 * - `unsupported`: downloaded but the format or file cannot be read (scanned PDF, 배포용 HWP, ...)
 * - `failed`: download or parsing failed in a way a later retry may fix (timeout, HTTP 5xx)
 * - `blocked`: the URL is not an allowed 나라장터 attachment address
 */
export type FileStatus = "ok" | "skipped" | "unsupported" | "failed" | "blocked";

export interface FileOutcome {
  name: string;
  url: string;
  status: FileStatus;
  kind?: DocKind;
  /** Characters of extracted text (before the per-notice cap). */
  chars?: number;
  /** Short reason for a status other than `ok`. Never contains secrets. */
  error?: string;
  /** A `failed` file whose cause may go away (timeout, connection error, HTTP 5xx / 429, an error page). */
  transient?: boolean;
}

/** A file whose text was extracted. */
export interface ExtractedDoc {
  name: string;
  kind: DocKind;
  /** Clean text with 〔N쪽〕 / 〔구역 N〕 markers. */
  text: string;
}

/**
 * What the extraction job writes to `bids.extraction_meta`. A superset of
 * ExtractionMeta in lib/db/types.ts (jsonb accepts the extra fields).
 */
export type ExtractionMetaRecord = Omit<ExtractionMeta, "files"> & {
  files: (FileOutcome & { sentChars?: number })[];
  /**
   * EXTRACTION_VERSION (prompt.ts) the notice was last processed with; missing
   * on results from before version 2. On an extracted notice it may be newer
   * than its requirements: a re-extraction that failed keeps the earlier
   * result and records the version and `upgrade_error`, so it is not retried.
   */
  v?: number;
  /** Why the latest re-extraction of an extracted notice failed (its earlier result was kept). */
  upgrade_error?: string;
  /** EXTRACTION_VERSION that upgrade_tries counts tries for. */
  upgrade_v?: number;
  /** Failed re-extraction tries for upgrade_v. */
  upgrade_tries?: number;
  /** After a transient re-extraction failure: ISO time before which the job does not try again. */
  upgrade_retry_at?: string;
  /**
   * True when the documents were excerpted to fit the input cap and a passage
   * with an eligibility keyword had to be left out (excerpt.ts). `truncated`
   * is set whenever any document was excerpted.
   */
  excerptMissed?: boolean;
  /** Model items dropped because they failed validation or their quote was not found. */
  dropped?: number;
  /** Model items whose rule was turned into a manual check. */
  downgraded?: number;
  /** Anthropic token usage, for cost tracking. */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  stopReason?: string;
  /**
   * Failed attempts since the notice last changed (job.ts). A transient failure
   * counts only once the notice had FREE_TRANSIENT_FAILURES of them.
   */
  attempts?: number;
  /** Transient failures (timeouts, HTTP 5xx / 429, connection errors) since the notice last changed. */
  transient?: number;
  /** ISO time before which the job does not try a failed notice again (backoff). */
  next_retry_at?: string;
  /** The error of the latest failed attempt. */
  last_error?: string;
  /** True once a failed notice has used all its attempts; the job no longer picks it. */
  gave_up?: boolean;
};
