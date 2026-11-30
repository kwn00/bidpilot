// Shared types for attachment extraction. Pure types only.

import type { ExtractionMeta } from "../db/types";

/** Document formats we can read. */
export type DocKind = "pdf" | "hwpx" | "hwp";

/**
 * What happened to one attachment.
 * - `ok`: text extracted
 * - `skipped`: not downloaded (not selected, or a format we never read, like .zip or .xlsx)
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
  /** Model items dropped because they failed validation or their quote was not found. */
  dropped?: number;
  /** Model items whose rule was turned into a manual check. */
  downgraded?: number;
  /** Anthropic token usage, for cost tracking. */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  stopReason?: string;
  /** Extraction attempts since the notice last changed, this one included (job.ts). */
  attempts?: number;
  /** The error of the latest failed attempt. */
  last_error?: string;
  /** True once a failed notice has used all its attempts; the job no longer picks it. */
  gave_up?: boolean;
};
