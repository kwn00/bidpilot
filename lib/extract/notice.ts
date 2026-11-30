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
//                (only archives / Office files / scans / 배포용 HWP).
// - failed:      nothing readable or the model call failed in a way a later
//                run may fix (timeouts, HTTP errors, blocked hosts, refusals,
//                no attachments yet). The job (job.ts) retries a failed notice
//                up to 3 attempts in all (extraction_meta.attempts); the
//                collector sets it back to api_only, with a fresh count, only
//                when the notice changes or gains attachments (lib/g2b/merge.ts).
// Requirements are only rewritten on `extracted`; otherwise the collector's
// API items stay and the engine adds its own "첨부 문서를 읽지 못함" item.

import type { RequirementsStatus } from "../domain/types";
import type { BidRow, BidUpdate } from "../db/types";
import { parseAttachments, toJson } from "../db/mappers";
import { downloadAttachment } from "./download";
import { parseDocument } from "./parse";
import { selectAttachments } from "./select";
import { buildUserMessage, MAX_INPUT_CHARS } from "./prompt";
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
}

async function readOne(a: { name: string; url: string }, deps: NoticeDeps): Promise<{ outcome: FileOutcome; doc?: ExtractedDoc }> {
  const download = deps.download ?? downloadAttachment;
  const parse = deps.parse ?? parseDocument;
  const got = await download(a.url, { signal: deps.signal });
  if (!got.ok) return { outcome: { name: a.name, url: a.url, status: got.status, error: got.error } };
  const parsed = await parse(got.bytes, got.contentType);
  if (!parsed.ok) return { outcome: { name: a.name, url: a.url, status: parsed.status, kind: parsed.kind, error: parsed.error } };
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

export async function extractNotice(row: CandidateRow, deps: NoticeDeps = {}): Promise<NoticeResult> {
  const now = deps.now ?? (() => new Date());
  const model = deps.model ?? extractModel();
  const meta: ExtractionMetaRecord = { model, files: [], truncated: false, at: now().toISOString() };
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
  if (attachments.length === 0) return finish("failed", "첨부 파일 정보가 아직 없음");

  const { selected, skipped } = selectAttachments(attachments);
  const read = await Promise.all(selected.map((a) => readOne(a, deps)));
  meta.files = [...read.map((r) => r.outcome), ...skipped];
  if (deps.signal?.aborted) return { update: null, status: null, meta, calledClaude: false, stopRun: true };

  const docs = read.flatMap((r) => (r.doc ? [r.doc] : []));
  if (docs.length === 0) {
    const status = selected.length === 0 ? "unsupported" : unreadStatus(meta.files);
    return finish(status, selected.length === 0 ? "읽을 수 있는 형식의 첨부가 없음" : "첨부 문서를 읽지 못함");
  }

  const apiReqs = apiRequirements(row.requirements).filter((r) => r.source.kind === "api");
  const message = buildUserMessage(
    { title: row.title, no: row.bid_no, agency: row.agency, demandAgency: row.demand_agency, contractMethod: row.contract_method, estPrice: row.est_price, apiRequirements: apiReqs },
    docs,
    deps.maxInputChars ?? MAX_INPUT_CHARS,
  );
  meta.truncated = message.truncated;
  let sentIndex = 0;
  meta.files = meta.files.map((f) => (f.status === "ok" ? { ...f, sentChars: message.sent[sentIndex++] } : f));

  const call = deps.claude ?? ((text: string, signal?: AbortSignal) => extractWithClaude(text, { model, signal }));
  const answer = await call(message.text, deps.signal);
  meta.model = answer.model;
  if (answer.usage) meta.usage = answer.usage;
  if (answer.stopReason) meta.stopReason = answer.stopReason;
  if (!answer.ok) {
    if (answer.stopRun) {
      // Leave the notice as it is; the next run retries it.
      meta.error = answer.error;
      return { update: null, status: null, meta, calledClaude: Boolean(answer.usage), stopRun: true, fatal: answer.fatal ? answer.error : undefined };
    }
    return finish("failed", answer.error);
  }

  const validation = validateExtraction(answer.value, docs.map((d) => d.text));
  if (!validation) return finish("failed", "Claude 결과의 형식이 올바르지 않음");
  meta.dropped = validation.dropped;
  meta.downgraded = validation.downgraded;

  const requirements = mergeRequirements({ stored: row.requirements, validation, docs, files: meta.files, truncated: message.truncated });
  return finish("extracted", undefined, {
    requirements: toJson(requirements),
    summary: validation.summary || row.summary,
    scope: validation.scope.length ? validation.scope : row.scope,
    keywords: mergeKeywords(row.keywords ?? [], validation.keywords),
  });
}
