// What the extraction job managed to read of each attachment, in words a
// user can act on. Pure: no I/O, safe on server and client.
//
// The job records one outcome per file in bids.extraction_meta.files
// (lib/extract/types.ts FileOutcome). The detail page shows which files were
// not read and why, so a 확인필요 caused by an unread file points to the file
// the user has to open.

import type { Attachment, AttachmentRead } from "./types";

/** What the job recorded for one file: status and short error (lib/extract FileOutcome). */
export interface FileRecord {
  name: string;
  url?: string;
  status?: string;
  error?: string;
}

/**
 * The plain-language reading of one file outcome. Unknown statuses count as
 * unread, so a file is never shown as read unless the job said `ok`.
 */
export function describeFile(f: FileRecord): Pick<AttachmentRead, "state" | "reason"> {
  const error = f.error ?? "";
  switch (f.status) {
    case "ok":
      return /앞부분만/.test(error) ? { state: "partial", reason: "길어서 앞부분만 읽음" } : { state: "read" };
    case "skipped": {
      const cap = /공고당 최대 (\d+)개/.exec(error);
      if (cap) return { state: "unread", reason: `공고당 ${cap[1]}개까지만 읽어서 건너뜀` };
      const ext = /\.([A-Za-z0-9]{1,6})\)/.exec(error)?.[1];
      if (/압축/.test(error)) {
        // .zip was skipped only before archives were opened (lib/extract parseArchive).
        if (!ext || ext.toLowerCase() === "zip") return { state: "unread", reason: "압축 파일을 열지 않음" };
        return { state: "unread", reason: `${ext.toUpperCase()} 압축 파일은 자동으로 읽지 않음` };
      }
      return { state: "unread", reason: ext ? `${ext.toUpperCase()} 파일은 자동으로 읽지 않음` : "이 형식은 자동으로 읽지 않음" };
    }
    case "unsupported":
      if (/^압축 파일 안 문서/.test(error)) {
        return { state: "unread", reason: /스캔/.test(error) ? "압축 파일 안 문서가 스캔한 이미지라 읽지 못함" : "압축 파일 안 문서를 읽지 못함" };
      }
      if (/스캔/.test(error)) return { state: "unread", reason: "스캔한 이미지 문서라 글자를 읽지 못함" };
      if (/암호/.test(error)) return { state: "unread", reason: "암호가 걸린 문서라 읽지 못함" };
      if (/쪽수/.test(error)) return { state: "unread", reason: "쪽수가 너무 많아 읽지 않음" };
      if (/Office/.test(error)) return { state: "unread", reason: "엑셀·워드 문서는 자동으로 읽지 않음" };
      if (/Excel|PowerPoint/.test(error)) return { state: "unread", reason: "엑셀·파워포인트 문서는 자동으로 읽지 않음" };
      if (/압축 파일 안에 읽을 수 있는 문서가 없음/.test(error)) return { state: "unread", reason: "압축 파일 안에 읽을 수 있는 문서가 없음" };
      if (/압축 파일 안 파일이 너무 많음/.test(error)) return { state: "unread", reason: "압축 파일 안 파일이 너무 많아 열지 않음" };
      if (/ZIP을 열지 못함/.test(error)) return { state: "unread", reason: "압축 파일을 열지 못함" };
      if (/압축|ZIP/.test(error)) return { state: "unread", reason: "압축 파일을 열지 않음" };
      if (/HWP 3\.0/.test(error)) return { state: "unread", reason: "옛 HWP(3.0) 문서라 읽지 못함" };
      if (/본문이 없음/.test(error)) return { state: "unread", reason: "읽을 수 있는 본문이 없음" };
      return { state: "unread", reason: "파일 형식을 읽지 못함" };
    case "failed":
      return { state: "unread", reason: "내려받거나 여는 중 오류가 나서 읽지 못함" };
    case "blocked":
      return { state: "unread", reason: "나라장터 첨부 주소가 아니라 열지 않음" };
    default:
      return { state: "unread", reason: "읽었는지 알 수 없음" };
  }
}

/** One AttachmentRead per recorded file, in the job's order. Duplicate URLs keep the first. */
export function attachmentReads(files: readonly FileRecord[]): AttachmentRead[] {
  const seen = new Set<string>();
  const out: AttachmentRead[] = [];
  for (const f of files) {
    const key = f.url ?? `name:${f.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: f.name, ...(f.url ? { url: f.url } : {}), ...describeFile(f) });
  }
  return out;
}

/** The reading recorded for an attachment: same URL first, else the same name. */
export function readOf(a: Attachment, reads: readonly AttachmentRead[]): AttachmentRead | undefined {
  return reads.find((r) => r.url === a.url) ?? reads.find((r) => !r.url && r.name === a.name);
}

/**
 * The notice's attachments, each with what the job made of it, followed by
 * recorded files that are no longer in the attachment list (none, normally).
 */
export function attachmentsWithReads(
  attachments: readonly Attachment[],
  reads: readonly AttachmentRead[],
): { name: string; url?: string; read?: AttachmentRead }[] {
  const used = new Set<AttachmentRead>();
  const out: { name: string; url?: string; read?: AttachmentRead }[] = attachments.map((a) => {
    const read = readOf(a, reads);
    if (read) used.add(read);
    return { name: a.name, url: a.url, ...(read ? { read } : {}) };
  });
  for (const r of reads) if (!used.has(r)) out.push({ name: r.name, ...(r.url ? { url: r.url } : {}), read: r });
  return out;
}
