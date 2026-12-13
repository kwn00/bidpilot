// 사전규격 (용역) items → `prespecs` rows. Pure; the collector does the I/O.
//
// id       사전규격등록번호 (bfSpecRgstNo).
// title    품명 (용역은 사업명), prdctClsfcNoNm.
// is_sw    swBizObjYn = Y, or an SW keyword in the title (same list as notices).
//          Only SW rows are stored.
// linked_bid_ids is merged with what is already stored (see collect.ts).

import type { Attachment } from "../domain/types";
import type { PrespecRow } from "../db/types";
import { toJson } from "../db/mappers";
import type { G2bItem } from "./envelope";
import { amountField, deriveKeywords, field, isSwTitle, parseKst, splitList } from "./normalize";
import { PRESPEC_FIELDS } from "./spec";

/** Every `prespecs` column the collector writes (collected_at keeps its insert default). */
export type PrespecWrite = Omit<PrespecRow, "collected_at">;

export interface NormalizedPrespec {
  row: PrespecWrite;
  isSw: boolean;
  /** 관련 입찰공고번호 (bid_no only, no 차수). */
  bidNos: string[];
}

/**
 * 대체 사업명 fields, kept as a harmless fallback. None of the 848 사전규격 stored in
 * production had them, and prdctClsfcNoNm was filled on all (spec.ts [L2], 2026-12-13).
 */
const TITLE_FALLBACKS = ["bsnsNm", "prdctNm"];

function specUrls(item: G2bItem): Attachment[] {
  const out: Attachment[] = [];
  for (let i = 1; i <= PRESPEC_FIELDS.specDocCount; i++) {
    const url = field(item, `${PRESPEC_FIELDS.specDocUrlPrefix}${i}`);
    if (!url || !/^https?:\/\//i.test(url) || out.some((a) => a.url === url)) continue;
    out.push({ name: `규격서 ${i}`, url });
  }
  return out;
}

export function normalizePrespec(item: G2bItem): NormalizedPrespec | null {
  const id = field(item, PRESPEC_FIELDS.no)?.replace(/\s+/g, "");
  const title = field(item, PRESPEC_FIELDS.title) ?? TITLE_FALLBACKS.map((k) => field(item, k)).find(Boolean);
  if (!id || !title) return null;
  const swFlag = field(item, PRESPEC_FIELDS.swBiz)?.toUpperCase() === "Y";
  const isSw = swFlag || isSwTitle(title);
  const bidNos = splitList(field(item, PRESPEC_FIELDS.bidNoList)).map((s) => s.replace(/\s+/g, "").split("-")[0]);
  const postedAt = parseKst(field(item, PRESPEC_FIELDS.postedAt)) ?? parseKst(field(item, PRESPEC_FIELDS.receivedAt));
  return {
    isSw,
    bidNos: bidNos.filter((n, i) => n && bidNos.indexOf(n) === i),
    row: {
      id,
      title,
      agency: field(item, PRESPEC_FIELDS.agency) ?? field(item, PRESPEC_FIELDS.demandAgency) ?? "",
      est_price: amountField(item, PRESPEC_FIELDS.budget),
      posted_at: postedAt,
      opinion_close_at: parseKst(field(item, PRESPEC_FIELDS.opinionCloseAt)),
      is_sw: isSw,
      linked_bid_ids: [],
      spec_urls: toJson(specUrls(item)),
      keywords: deriveKeywords(title),
      raw: toJson({ item }),
    },
  };
}
