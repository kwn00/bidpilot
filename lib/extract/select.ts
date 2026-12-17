// Which attachments of a notice to read. Pure: no I/O.

import type { Attachment } from "../domain/types";
import type { FileOutcome } from "./types";
import { extensionOf } from "./text";

export const MAX_FILES_PER_NOTICE = 4;

/** Name keywords in order of preference: 공고문, 제안요청서, 과업지시서, 규격서. */
const PRIORITY: readonly RegExp[] = [/공고/, /제안\s*요청|RFP/i, /과업/, /규격/];
/** Forms, price sheets and the standard 계약조건·서약 packs every notice carries: read last. */
const FORM_RE = /서식|양식|별지|산출|내역서|견적|서약|확약|위임장|신청서|이행각서|행동규범|일반조건|특수조건/;
/**
 * Extensions we read, or try to read (no extension: decided by the bytes). A
 * .zip is opened and the documents in it are read (parse.ts parseArchive).
 */
const READABLE_EXT = new Set(["pdf", "hwp", "hwpx", "docx", "zip", ""]);
const ARCHIVE_EXT = new Set(["zip", "7z", "alz", "egg", "rar", "tar", "gz"]);

/** Lower is read first. Also ranks the documents inside an archive. */
export function attachmentScore(name: string): number {
  const idx = PRIORITY.findIndex((re) => re.test(name));
  return (idx === -1 ? PRIORITY.length + 2 : idx) + (FORM_RE.test(name) ? 3 : 0);
}

/** True when an attachment we did not read probably holds eligibility text (see merge.ts): a 공고문-like name, or an archive. */
export function looksImportant(name: string): boolean {
  return PRIORITY.some((re) => re.test(name)) || ARCHIVE_EXT.has(extensionOf(name));
}

/**
 * Up to `max` attachments to read, best first. Others are reported as
 * skipped: formats we never read (7z/ALZ/RAR archives, spreadsheets, images), and
 * readable ones beyond the cap. Duplicate URLs are dropped.
 */
export function selectAttachments(list: readonly Attachment[], max = MAX_FILES_PER_NOTICE): { selected: Attachment[]; skipped: FileOutcome[] } {
  const seen = new Set<string>();
  const unique = list.filter((a) => (seen.has(a.url) ? false : (seen.add(a.url), true)));
  const readable: { a: Attachment; i: number }[] = [];
  const skipped: FileOutcome[] = [];
  unique.forEach((a, i) => {
    const ext = extensionOf(a.name);
    if (READABLE_EXT.has(ext)) readable.push({ a, i });
    else skipped.push({ name: a.name, url: a.url, status: "skipped", error: ARCHIVE_EXT.has(ext) ? `압축 파일(.${ext})은 읽지 않음` : `읽지 않는 형식(.${ext})` });
  });
  readable.sort((x, y) => attachmentScore(x.a.name) - attachmentScore(y.a.name) || x.i - y.i);
  const selected = readable.slice(0, max).map((r) => r.a);
  for (const r of readable.slice(max)) skipped.push({ name: r.a.name, url: r.a.url, status: "skipped", error: `공고당 최대 ${max}개만 읽음` });
  return { selected, skipped };
}
