import "server-only";

// Extraction for one notice: pick attachments → download → parse → one
// Claude call → validate → merge. Returns the columns to write; the job
// (job.ts) does the writing.
//
// Status written to bids.requirements_status:
// - extracted:   at least one document was read and the model answered.
//                Incomplete readings add manual items (merge.ts), so the
//                verdict stays 확인필요 where it must.
// - unsupported: nothing readable, and retrying would fail the same way
//                (only archives / Office files / scans / 배포용 HWP), or the
//                notice has no attachment at all. Trying again on our side
//                cannot help the latter: the collector asks 나라장터 again while
//                the notice is open (lib/g2b/late-attachments.ts) and queues it
//                when files appear.
// - failed:      nothing readable or the model call failed in a way a later
//                run may fix (timeouts, HTTP errors, blocked hosts, refusals).
//                The job (job.ts) retries a failed notice after a backoff
//                (extraction_meta.next_retry_at), up to 3
//                attempts in all (extraction_meta.attempts); the collector sets
//                it back to api_only, with a fresh count, only when the notice
//                changes or gains attachments (lib/g2b/merge.ts).
//                `transient` on the result: every failure was of a kind that
//                may go away (timeouts, connection errors, HTTP 5xx / 429 from
//                the file server or Claude, an error page instead of the file).
//                The job backs off without spending an attempt on it, up to
//                FREE_TRANSIENT_FAILURES times. `network` as well: every failure
//                was at the network level (no error page: the server did not
//                answer), the only kind that counts toward stopping the run.
// Nothing is written (update null) when the run's deadline cut the notice
// off, or when Claude rejected the key / model / billing (the run stops).
// Requirements are only rewritten on `extracted`; otherwise the collector's
// API items stay and the engine adds its own "첨부 문서를 읽지 못함" item.

import type { RequirementsStatus } from "../domain/types";
import type { BidRow, BidUpdate } from "../db/types";
import { parseAttachments, toJson } from "../db/mappers";
import { downloadAttachment } from "./download";
import { parseDocument } from "./parse";
import { selectAttachments } from "./select";
import { buildUserMessage, EXTRACTION_VERSION, MAX_INPUT_CHARS } from "./prompt";
import { extractWithClaude, extractModel, type ClaudeExtraction } from "./claude";
import { validateExtraction } from "./schema";
import { apiRequirements, mergeKeywords, mergeRequirements } from "./merge";
import type { ExtractedDoc, ExtractionMetaRecord, FileOutcome } from "./types";

/** Columns the job reads for each candidate notice (from bids_current, or bids before 0004). */
export const CANDIDATE_COLUMNS =
  "id,bid_no,title,agency,demand_agency,contract_method,est_price,attachments,requirements,keywords,summary,scope,close_at,posted_at,updated_at,requirements_status,extraction_meta,notice_kind";

export type CandidateRow = Pick<
  BidRow,
  | "id"
  | "bid_no"
  | "title"
  | "agency"
  | "demand_agency"
  | "contract_method"
  | "est_price"
  | "attachments"
  | "requirements"
  | "keywords"
  | "summary"
  | "scope"
  | "close_at"
  | "posted_at"
  | "updated_at"
  | "requirements_status"
  | "extraction_meta"
  | "notice_kind"
>;

export interface NoticeDeps {
  download?: typeof downloadAttachment;
  parse?: typeof parseDocument;
  claude?: (userText: string, signal?: AbortSignal) => Promise<ClaudeExtraction>;
  now?: () => Date;
  /** The job's deadline. */
  signal?: AbortSignal;
  model?: string;
  maxInputChars?: number;
}

export interface NoticeResult {
  /** Null: do not write (the run stopped mid-notice; the next run retries it). */
  update: BidUpdate | null;
  status: RequirementsStatus | null;
  meta: ExtractionMetaRecord;
  calledClaude: boolean;
  stopRun?: boolean;
  fatal?: string;
  /** A `failed` result whose cause may go away by itself (see the top of this file). */
  transient?: boolean;
  /**
   * A transient result whose every failure was at the network level: a timeout, a connection
   * or DNS error, HTTP 5xx / 429 / 408 from the file server or from Claude. Not set for an error
   * page received instead of the file: that server answered, and such pages (a login or viewer
   * page) are often one notice's. The job stops the run after a few of these in a row (job.ts).
   */
  network?: boolean;
}

/** extraction_meta.error of a notice listed without any attachment (mostly 전자시담). */
export const NO_ATTACHMENTS = "첨부 파일이 없는 공고";

/** One attachment read; `network`: its download failed at the network level (download.ts `transient`). */
type ReadOutcome = { outcome: FileOutcome; doc?: ExtractedDoc; network?: boolean };

async function readOne(a: { name: string; url: string }, deps: NoticeDeps): Promise<ReadOutcome> {
  const download = deps.download ?? downloadAttachment;
  const parse = deps.parse ?? parseDocument;
  const got = await download(a.url, { signal: deps.signal });
  if (!got.ok) {
    const transient = got.transient === true;
    return { outcome: { name: a.name, url: a.url, status: got.status, error: got.error, ...(transient ? { transient: true } : {}) }, ...(transient ? { network: true } : {}) };
  }
  const parsed = await parse(got.bytes, got.contentType);
  if (!parsed.ok) {
    return { outcome: { name: a.name, url: a.url, status: parsed.status, kind: parsed.kind, error: parsed.error, ...(parsed.transient ? { transient: true } : {}) } };
  }
  return {
    outcome: { name: a.name, url: a.url, status: "ok", kind: parsed.kind, chars: parsed.chars, ...(parsed.cut ? { error: "파일 텍스트가 길어 앞부분만 사용" } : {}) },
    doc: { name: a.name, kind: parsed.kind, text: parsed.text },
  };
}

/** Status when no document could be read. */
export function unreadStatus(files: readonly FileOutcome[]): "failed" | "unsupported" {
  const tried = files.filter((f) => f.status !== "skipped");
  if (tried.some((f) => f.status === "failed" || f.status === "blocked")) return "failed";
  return "unsupported";
}

/** True when every file that failed (or was blocked) failed in a way that may go away. */
export function onlyTransientFailures(files: readonly FileOutcome[]): boolean {
  const bad = files.filter((f) => f.status === "failed" || f.status === "blocked");
  return bad.length > 0 && bad.every((f) => f.status === "failed" && f.transient === true);
}

/** True when every file that failed (or was blocked) failed to download at the network level. */
function onlyNetworkFailures(read: readonly ReadOutcome[]): boolean {
  const bad = read.filter((r) => r.outcome.status === "failed" || r.outcome.status === "blocked");
  return bad.length > 0 && bad.every((r) => r.network === true);
}

export async function extractNotice(row: CandidateRow, deps: NoticeDeps = {}): Promise<NoticeResult> {
  const now = deps.now ?? (() => new Date());
  const model = deps.model ?? extractModel();
  const meta: ExtractionMetaRecord = { v: EXTRACTION_VERSION, model, files: [], truncated: false, at: now().toISOString() };
  const finish = (status: RequirementsStatus, error?: string, extra: BidUpdate = {}): NoticeResult => {
    if (error) meta.error = error;
    meta.at = now().toISOString();
    return {
      status,
      meta,
      calledClaude: Boolean(meta.usage),
      update: { requirements_status: status, extraction_meta: toJson(meta), updated_at: meta.at, ...extra },
    };
  };

  const attachments = parseAttachments(row.attachments);
  if (attachments.length === 0) return finish("unsupported", NO_ATTACHMENTS);

  const { selected, skipped } = selectAttachments(attachments);
  const read = await Promise.all(selected.map((a) => readOne(a, deps)));
  meta.files = [...read.map((r) => r.outcome), ...skipped];
  if (deps.signal?.aborted) return { update: null, status: null, meta, calledClaude: false, stopRun: true };

  const docs = read.flatMap((r) => (r.doc ? [r.doc] : []));
  if (docs.length === 0) {
    if (selected.length === 0) return finish("unsupported", "읽을 수 있는 형식의 첨부가 없음");
    const status = unreadStatus(meta.files);
    if (status === "failed" && onlyTransientFailures(meta.files)) {
      return { ...finish("failed", "첨부 파일 서버의 일시 오류로 내려받지 못함"), transient: true, ...(onlyNetworkFailures(read) ? { network: true } : {}) };
    }
    return finish(status, "첨부 문서를 읽지 못함");
  }

  const apiReqs = apiRequirements(row.requirements).filter((r) => r.source.kind === "api");
  const message = buildUserMessage(
    { title: row.title, no: row.bid_no, agency: row.agency, demandAgency: row.demand_agency, contractMethod: row.contract_method, estPrice: row.est_price, apiRequirements: apiReqs },
    docs,
    deps.maxInputChars ?? MAX_INPUT_CHARS,
  );
  meta.truncated = message.truncated;
  if (message.missed) meta.excerptMissed = true;
  let sentIndex = 0;
  meta.files = meta.files.map((f) => (f.status === "ok" ? { ...f, sentChars: message.sent[sentIndex++] } : f));

  const call = deps.claude ?? ((text: string, signal?: AbortSignal) => extractWithClaude(text, { model, signal }));
  const answer = await call(message.text, deps.signal);
  meta.model = answer.model;
  if (answer.usage) meta.usage = answer.usage;
  if (answer.stopReason) meta.stopReason = answer.stopReason;
  if (!answer.ok) {
    if (answer.fatal || (answer.stopRun && !answer.transient)) {
      // Leave the notice as it is (bad configuration, or the run's deadline); a later run retries it.
      meta.error = answer.error;
      return { update: null, status: null, meta, calledClaude: Boolean(answer.usage), stopRun: true, fatal: answer.fatal ? answer.error : undefined };
    }
    // Claude's transient errors (timeout, connection error, 5xx, 429) are all network-level.
    if (answer.transient) return { ...finish("failed", answer.error), transient: true, network: true, ...(answer.stopRun ? { stopRun: true } : {}) };
    return finish("failed", answer.error);
  }

  const validation = validateExtraction(answer.value, docs.map((d) => d.text));
  if (!validation) return finish("failed", "Claude 결과의 형식이 올바르지 않음");
  meta.dropped = validation.dropped;
  meta.downgraded = validation.downgraded;

  const requirements = mergeRequirements({ stored: row.requirements, validation, docs, files: meta.files, truncated: message.missed });
  return finish("extracted", undefined, {
    requirements: toJson(requirements),
    summary: validation.summary || row.summary,
    scope: validation.scope.length ? validation.scope : row.scope,
    keywords: mergeKeywords(row.keywords ?? [], validation.keywords),
  });
}
