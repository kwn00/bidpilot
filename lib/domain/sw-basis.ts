import type { Bid } from "./types";

// Why the collector counted a notice as SW work (lib/g2b/normalize.ts classifySw,
// stored as bids.raw.swReasons). The strings are the collector's own:
//   "정보화사업"            infoBizYn = Y
//   "SW사업"               swBizObjYn = Y
//   "업종 1468"            1468 (소프트웨어사업자) in 면허제한정보
//   "분류 'ICT 서비스 > …'"  공공조달분류
//   "공고명 '…', '…'"       SW words in the title
// Everything but the title is something the 발주기관 or 나라장터 set on the notice;
// a title alone can be a 시설·교육·행사 notice that only sounds like IT work.

const TITLE = /^공고명\s/;

/** True when the only reason a notice counts as SW is words in its title. Unknown reasons: false. */
export function titleOnlySw(bid: Pick<Bid, "swReasons">): boolean {
  const reasons = bid.swReasons;
  return reasons !== undefined && reasons.length > 0 && reasons.every((r) => TITLE.test(r));
}

/** The reasons in plain words, strongest first (what the notice says before what its title says). */
export function swBasisLabels(reasons: readonly string[]): string[] {
  const out = reasons.map((r) => {
    if (r === "정보화사업") return "정보화사업 공고";
    if (r === "SW사업") return "SW사업 대상";
    const license = r.match(/^업종\s*(\d+)$/);
    if (license) return license[1] === "1468" ? "참가 업종 소프트웨어사업자(1468)" : `참가 업종 ${license[1]}`;
    const category = r.match(/^분류\s*'(.+)'$/);
    if (category) return `조달분류 ${category[1]}`;
    const title = r.match(/^공고명\s*(.+)$/);
    if (title) return `공고명 ${title[1]}`;
    return r;
  });
  return [...new Set(out)];
}
