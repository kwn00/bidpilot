// 공공데이터포털 조달청 OpenAPI facts, in one place.
//
// The API itself cannot be called from the environment this was written in, so
// every fact below cites where it came from: the official data.go.kr pages [O1][O2],
// the first live run [L1], stored production responses [L2], or secondary sources. Anything marked `// UNVERIFIED`
// has no official or live source yet: check it against a live response
// (collection_runs.error and the logged resultMsg) or the 활용가이드 docx, then
// correct it here. Nothing else in lib/g2b hardcodes an endpoint, operation,
// parameter or field name.
//
// Confirmed by the first live run on Vercel (2026-12-01, `[collect] ok in 21s`, 43
// requests): the v1.3 address (BidPublicInfoService02, `api v1.3`), numOfRows 999, the
// 면허제한 / 참가가능지역 range lookups (inqryDiv=1), the attachment operation, and these
// list fields, all present on live notices: sucsfbidLwltRate, asignBdgtAmt, ntceKindNm
// (등록공고 / 변경공고 / 재공고 / 취소공고), chgDt, srvceDivNm, infoBizYn, bfSpecRgstNo,
// bidNtceDtlUrl, pubPrcrmntLrgClsfcNm / pubPrcrmntMidClsfcNm. bidClseDt is empty on 직찰
// notices (36 of 314); normalize.ts then uses opengDt.
//
// Confirmed from the raw responses stored in the production database [L2] (read-only
// query, 2026-12-13: 2,732 notices, 4,004 면허제한 rows, 848 사전규격): sucsfbidMthdNm,
// chgNtceRsn and bidNtceUrl on list items; the lcnsLmtNm and permsnIndstrytyList formats;
// bidNtceNoList and specDocFileUrl1..5 / swBizObjYn on 사전규격. Items still marked
// UNVERIFIED below were not settled by any of these.
//
// Sources
// [S1] npm @opendata-kr/narajangteo-bid-mcp@0.6.0 (published 2026-07-14),
//      dist/index.js: base URL, operation names, inqryDiv=2 lookups, list and
//      eligibility field names.
// [S2] npm @opendata-kr/core@0.5.0 (2026-07-21), dist/client.js, errors.js,
//      params.js: JSON envelope, items shape variants, XML gateway errors,
//      inqryBgnDt/inqryEndDt as YYYYMMDDHHMM, codes 00/03/30.
// [S3] npm @opendata-kr/narajangteo-prespec-mcp@0.3.0, dist/index.js:
//      사전규격 base URL, operations, inqryDiv 1/2/3, field names.
// [S4] Web search 2026-11-30 quoting data.go.kr 15129394 / 15058815 notices:
//      "(26.11.10) ... 조회기간 조정 ... 입찰공고정보 (기존) 1개월 (변경) 7일".
// [S5] Web search 2026-11-30 summarising developer repos and PRs written
//      after the change (kmsrepo/g2b-bid-mcp, JinhyeokKo/bid-mcp and others):
//      활용가이드 v1.3 (2026-11-10) moved to BidPublicInfoService02 with an
//      `02` suffix on operation names; calling the old address with a key
//      approved for 02 returns code 30; the old URL is said to stop 90 days
//      after the 2026-11-03 notice; "07 입력범위값 초과" past 7 days
//      (11/01 00:00 ~ 11/07 23:59 accepted, ~ 11/08 00:00 rejected);
//      attachments split into getBidPblancListInfoAtchFileInfo02;
//      numOfRows 999 reported to work.
// [S6] data.go.kr common gateway error table (web search 2026-11-30):
//      10, 12, 20, 22, 23, 30, 31 ...
// [O1] data.go.kr 조달청_나라장터 입찰공고정보서비스 (15129394), the dataset page
//      https://www.data.go.kr/data/15129394/openapi.do and its catalog record
//      https://data.go.kr/catalog/15129394/openapi.json, read 2026-12-13:
//      End Point https://apis.data.go.kr/1230000/ad/BidPublicInfoService02,
//      수정일 2026-11-10, 29 상세기능 including "입찰공고목록 정보에 대한 첨부파일정보조회",
//      면허제한정보조회, 참가가능지역정보조회 and 용역조회; the 26.11.10 notice
//      "전체 오퍼레이션에 대한 요청파라미터 조회기간 ... (기존) 1개월 (변경) 7일";
//      신청 가능 트래픽 "개발계정 : 1,000"; the gateway error table (01, 04, 05, 10,
//      12, 20, 22, 23, 29, 30, 31). Operation names themselves are not on the page.
// [O2] data.go.kr catalog record https://data.go.kr/catalog/15129437/openapi.json,
//      read 2026-12-13: 조달청_나라장터 사전규격정보서비스, basePath
//      /1230000/ao/HrcspSsstndrdInfoService (no 02), dateModified 2026-08-10.
// [L1] The first live run (2026-12-01), see the paragraph above.
// [L2] Raw responses stored by the production collector (bids.raw, prespecs.raw),
//      read with read-only SQL on 2026-12-13. Counts are of that day's rows.
// [L3] The production collect run of 2026-12-28 12:23 KST (Vercel function log), and the
//      기초금액 stored in the production database by then (read-only SQL).
// [S7] Web search 2026-12-13, developer repos and PRs (JinhyeokKo/bid-mcp README,
//      kakao-harris-lee/bid-vector-v2 PR 130, hyukcap-rgb/brobro PR 1): the
//      attachment operation getBidPblancListInfoAtchFileInfo02 needs bsnsDivCd
//      (1 물품, 5 용역); the 02 change came with data.go.kr notice
//      NOTICE_0000000005128 of 2026-11-03, and the old URL stops 90 days after it
//      (about 2027-02-01). The notice itself could not be read from here.
// [S8] Secondary sources read 2026-12-17: npm @opendata-kr/narajangteo-bid-mcp@0.6.0
//      (src/api/endpoints.ts: 용역 기초금액 operation getBidPblancListInfoServcBsisAmount
//      on BidPublicInfoService; src/tools/basisAmount.ts: called with inqryDiv=2 and
//      bidNtceNo only; src/api/schema.ts: row fields bidNtceNo, bidNtceOrd, bssamt,
//      rsrvtnPrceRngBgnRate, rsrvtnPrceRngEndRate, bssamtOpenDt) and the JinhyeokKo/bid-mcp
//      README (getBidPblancListInfoServcBsisAmount02, "용역 기초금액조회", field bssamt).
//      Not yet seen answering from the production key.
// [M]  Field names remembered from the pre-2025 BidPublicInfoService04 용역
//      response. Likely unchanged, not checked against the current service.
// [T]  The task brief for this collector (owner's notes).

// ---- services ---------------------------------------------------------------

/** One deployable address of a service. `suffix` is appended to every operation name. */
export interface ServiceVariant {
  id: string;
  baseUrl: string;
  suffix: string;
}

/**
 * A data.go.kr service with its addresses in order of preference. The client
 * tries the first; on "no such service" (code 12, HTTP 404) or "key not
 * registered / approved for this service" (code 30, 20) it tries the next one
 * and keeps whichever answered for the rest of the process. After that, an
 * operation missing on the kept address (12, 404) is tried on the others.
 */
export interface ServiceSpec {
  name: string;
  /** data.go.kr dataset id, for the 활용신청 hint in error messages. */
  datasetId: string;
  variants: readonly ServiceVariant[];
}

/** 조달청_나라장터 입찰공고정보서비스 (data.go.kr 15129394). */
export const BID_SERVICE: ServiceSpec = {
  name: "입찰공고정보서비스",
  datasetId: "15129394",
  variants: [
    // [O1] official End Point since 2026-11-10; [L1] answered with the 02 operation names.
    { id: "v1.3", baseUrl: "https://apis.data.go.kr/1230000/ad/BidPublicInfoService02", suffix: "02" },
    // [S1][T] Post-차세대 (2025) address. Fallback only: said to stop about 2027-02-01,
    // 90 days after the 2026-11-03 notice [S5][S7]. Once it answers 12 / 404 the client
    // simply keeps v1.3; remove this entry after that date.
    { id: "2025", baseUrl: "https://apis.data.go.kr/1230000/ad/BidPublicInfoService", suffix: "" },
  ],
};

/** 조달청_나라장터 사전규격정보서비스. */
export const PRESPEC_SERVICE: ServiceSpec = {
  name: "사전규격정보서비스",
  datasetId: "15129437", // [O2]
  variants: [
    // [S3][O2]: the official base path has no 02 and was last changed 2026-08-10, before the
    // 2026-11-10 change of the bid service.
    { id: "2025", baseUrl: "https://apis.data.go.kr/1230000/ao/HrcspSsstndrdInfoService", suffix: "" },
  ],
};

// ---- operations (names without the variant suffix) ----------------------------

export const OPS = {
  /** 입찰공고목록 정보에 대한 용역조회 [S1][T] */
  bidListServc: "getBidPblancListInfoServc",
  /** 면허제한정보 (all 업무구분 together) [S1] */
  bidLicenseLimit: "getBidPblancListInfoLicenseLimit",
  /** 참가가능지역정보 (all 업무구분 together) [S1] */
  bidRegion: "getBidPblancListInfoPrtcptPsblRgn",
  /** 첨부파일정보조회, split out of the list in v1.3 [O1][S5][L1]. Only called on the v1.3 address. */
  bidAttachments: "getBidPblancListInfoAtchFileInfo",
  /**
   * 용역 기초금액조회 [S8][L3]: 93 notices have an amount stored from it. Asked per notice
   * (inqryDiv=2, bidNtceNo) for open 적격심사 SW notices without a 기초금액 (base-price.ts).
   */
  bidBasisAmountServc: "getBidPblancListInfoServcBsisAmount",
  /** 용역 사전규격 목록 [S3] */
  prespecListServc: "getPublicPrcureThngInfoServc",
} as const;

/** Variants that have the attachments operation at all. */
export const ATTACHMENT_OP_VARIANTS: readonly string[] = ["v1.3"];

/**
 * Extra parameters of the attachment operation. 업무구분코드 5 = 용역; [S7] says the v1.3
 * operation requires it (1 물품, 5 용역). UNVERIFIED: secondary sources only. Sending it
 * where it is not needed does no harm (the gateway ignores unknown parameters).
 */
export const ATTACHMENT_PARAMS = { bsnsDivCd: "5" } as const;

// ---- request parameters ---------------------------------------------------------

/** 조회구분 [S1][S3][T]. */
export const INQRY_DIV = {
  /** 등록일시 (bids: 공고게시일시) */
  registered: "1",
  /** 입찰공고번호 / 사전규격등록번호 */
  byNumber: "2",
  /** 변경일시 */
  changed: "3",
} as const;

/**
 * Range-query support of the eligibility and attachment operations.
 * [S1] uses inqryDiv=2 (by number) for both; inqryDiv=1 with a date range is
 * the documented pattern of the other operations. [L1]: the range call (inqryDiv=1)
 * answered for both. If one is ever rejected (resultCode 08/10/11), the collector
 * falls back to per-notice lookups within PER_NOTICE_LOOKUP_CAP.
 */
export const RANGE_INQRY_DIV = INQRY_DIV.registered;

/**
 * Largest calendar-day difference between inqryBgnDt and inqryEndDt.
 * [O1][S4] 7 days since 2026-11-10, for every operation; [S5] boundary: begin day + 6 at 23:59 is the
 * last accepted end. Applied to 사전규격 too, to be safe (its own limit may be
 * a month).
 */
export const MAX_SPAN_DAYS = 6;

/**
 * Rows per page. [S5][L1]: 999 accepted on the list operations. An operation that answers 07
 * at 999 is retried at SAFE_PAGE_SIZE and keeps it if that works (client.ts).
 */
export const PAGE_SIZE = 999;
/** [S1][S3] use 100 as their documented maximum. */
export const SAFE_PAGE_SIZE = 100;

/**
 * Requests per operation per day on a development account. [O1] "개발계정 : 1,000"; the page
 * does not spell out the unit, per operation per day is the portal's usual rule [T].
 */
export const DAILY_LIMIT_PER_OPERATION = 1000;

/** Per-notice fallback lookups allowed per operation per run (keeps the daily budget predictable). */
export const PER_NOTICE_LOOKUP_CAP = 40;

/**
 * Least time between two request starts, over all operations (client.ts). [L3]: about 70 requests
 * in 8 seconds were answered, the last 30 of them (용역 목록, by number) within 0.3 s; the next ones
 * got HTTP 429, and so did every retry over the following 5 seconds at 2 to 4 requests a second.
 * So the limit is not a plain per-second one; its real window and count are UNVERIFIED (no official
 * figure found). Half a second keeps the largest run (all per-notice caps, ~230 requests) near 2 minutes.
 */
export const REQUEST_INTERVAL_MS = 500;

/** Pauses for every request after a rate limit answer, one per episode in a row (client.ts). */
export const THROTTLE_PAUSES_MS: readonly number[] = [10_000, 30_000, 60_000];

// ---- result codes ------------------------------------------------------------------

/**
 * header.resultCode (JSON) or cmmMsgHeader.returnReasonCode (XML gateway
 * errors). [S2] 00, 03, 30; [S5] 07; [O1] 01, 04, 05, 10, 12, 20, 22, 23, 29, 30, 31.
 * 02, 06, 08, 11, 21, 32 and 33 follow the usual data.go.kr table. UNVERIFIED: not in [O1].
 */
export const RESULT_CODES = {
  ok: ["00", "0"],
  noData: ["03"],
  /** 입력범위값 초과 (e.g. window too long, numOfRows too large) [S5] */
  range: ["07"],
  /** 일일 트래픽 초과 [S6] */
  quota: ["22"],
  /** 초당 요청 초과: retry after a pause [S6] */
  throttle: ["23"],
  /**
   * 등록되지 않은 서비스키(30), 기한 만료(31), 접근 거부(20), 차단 IP(29) [O1];
   * 일시 중지(21), 미등록 IP(32) [S2][S6]. All stop further calls in a run.
   */
  key: ["20", "21", "29", "30", "31", "32", "33"],
  /** 서비스 없음 또는 폐기(12) [S6] */
  noService: ["12"],
  /** 허용되지 않은 HTTP 요청(04) [O1], 날짜 형식(06), 필수값(08), 잘못된 파라미터(10) [O1], 필수 파라미터 없음(11) */
  param: ["04", "06", "08", "10", "11"],
  /** 어플리케이션(01), DB(02), 서비스 시간 초과(05): transient, retried */
  server: ["01", "02", "05"],
} as const;

// ---- response fields ------------------------------------------------------------------

/** 입찰공고 목록 (용역) item fields. */
export const BID_FIELDS = {
  no: "bidNtceNo", // [S1]
  ord: "bidNtceOrd", // [S1]
  title: "bidNtceNm", // [S1]
  agency: "ntceInsttNm", // [S1] 공고기관
  demandAgency: "dminsttNm", // [S1] 수요기관
  contractMethod: "cntrctCnclsMthdNm", // [S1] 계약체결방법
  awardMethod: "sucsfbidMthdNm", // [M][T][L2] 낙찰방법, "계약방법-낙찰방법", on every notice
  estPrice: "presmptPrce", // [S1] 추정가격
  budget: "asignBdgtAmt", // [M][T][L1] 배정예산
  lowerRate: "sucsfbidLwltRate", // [M][T][L1] 낙찰하한율
  postedAt: "bidNtceDt", // [S1] 공고일시
  closeAt: "bidClseDt", // [S1] 입찰마감일시
  openAt: "opengDt", // [S1] 개찰일시
  noticeKind: "ntceKindNm", // [M][T][L1] 등록공고 / 변경공고 / 재공고 / 취소공고
  changedAt: "chgDt", // [M][T][L1] 변경일시
  changeReason: "chgNtceRsn", // [M][T][L2] 변경공고사유; key on every notice, filled on 변경공고
  detailUrl: "bidNtceDtlUrl", // [S1][L1]
  noticeUrl: "bidNtceUrl", // [M][L2] fallback, filled on every notice; bidNtceDtlUrl is always there [L1]
  workType: "srvceDivNm", // [M][L1] 용역구분명 (일반용역/기술용역)
  infoBiz: "infoBizYn", // [M][T][L1] 정보화사업여부
  /**
   * [S3] on 사전규격 only: not on any of 2,732 stored notices [L2]. Kept as a harmless
   * fallback; on notices the SW filter relies on infoBizYn, 업종 1468, the
   * 공공조달분류 and the title.
   */
  swBiz: "swBizObjYn",
  prespecNo: "bfSpecRgstNo", // [M] 사전규격등록번호; present on live notices (first run 2026-12-01)
  /**
   * 공공조달분류 대분류 / 중분류, e.g. "ICT 서비스" / "운영 및 유지관리". Seen on every live
   * notice in the first run (2026-12-01); not in the secondary sources. The SW filter uses it.
   */
  categoryLarge: "pubPrcrmntLrgClsfcNm",
  categoryMid: "pubPrcrmntMidClsfcNm",
  regionLimitName: "prtcptLmtRgnNm", // [S1] 참가제한지역 (also a search param)
  /**
   * 기술능력평가 / 입찰가격평가 배점 비율 (%), e.g. "90" / "10". Observed in stored list
   * responses, 2026-12-04: present on every stored notice, "" when the notice has none;
   * set on 협상 notices only, as 90/10, 80/20, 70/30 or 60/40.
   */
  techRatio: "techAbltEvlRt",
  priceRatio: "bidPrceEvlRt",
  /** ntceSpecDocUrl1..10 / ntceSpecFileNm1..10 [S1] */
  specDocUrlPrefix: "ntceSpecDocUrl",
  specFileNamePrefix: "ntceSpecFileNm",
  specDocCount: 10,
} as const;

/** 면허제한정보 row fields. */
export const LICENSE_FIELDS = {
  no: "bidNtceNo", // [S1]
  ord: "bidNtceOrd", // [S1]
  /** e.g. "소프트웨어사업자(컴퓨터관련서비스사업)/1468" — name and 4-digit 업종코드 [M][L2]: every stored row matches "name/NNNN". */
  name: "lcnsLmtNm", // [S1]
  /**
   * 허용업종목록: other 업종 also accepted. "[name/code],[name/code]" [L2], filled on few
   * rows (63 of 4,004); usually "". licenseCodes() picks out the 4-digit codes.
   */
  permitted: "permsnIndstrytyList", // [S1]
  /**
   * 제한그룹번호 (1–7 and 19 seen [L2]): rows in different groups are alternatives (OR).
   * Meaning UNVERIFIED [M]: consistent with [L2] (e.g. 1468, 1469 and 1426 each in their
   * own group on one notice, while 0036 and 1468 share a group), but no official source.
   */
  group: "lmtGrpNo",
} as const;

/** 참가가능지역정보 row fields. */
export const REGION_FIELDS = {
  no: "bidNtceNo", // [S1]
  ord: "bidNtceOrd", // [S1]
  /** e.g. "서울특별시", "경기도 수원시" (시·군 level possible) */
  name: "prtcptPsblRgnNm", // [S1]
} as const;

/**
 * 첨부파일 정보 row fields (v1.3). Candidates in order; all UNVERIFIED [S1][S5]. As of
 * 2026-12-13 the attachment lookup had not stored a single file [L2] (bsnsDivCd was only
 * sent from then on), so no live row has been seen yet.
 */
export const ATTACHMENT_FIELDS = {
  no: "bidNtceNo",
  ord: "bidNtceOrd",
  name: ["atchFileNm", "fileNm", "ntceSpecFileNm"],
  url: ["atchFileUrl", "fileUrl", "ntceSpecDocUrl"],
} as const;

/** 기초금액 row fields (용역) [S8]. no, ord and amount: [L3]. The 예비가격 range fields: UNVERIFIED, secondary sources only. */
export const BASIS_FIELDS = {
  no: "bidNtceNo",
  ord: "bidNtceOrd",
  /** 기초금액 (원, 부가세 포함) */
  amount: "bssamt",
  /** 예비가격 범위 시작·끝 (%, e.g. -2 / +2). Read for the log only; not stored yet. */
  rangeBegin: "rsrvtnPrceRngBgnRate",
  rangeEnd: "rsrvtnPrceRngEndRate",
} as const;

/** Per-notice 기초금액 lookups per collect run (4 runs a day ≤ 120 of the 1,000 daily requests). */
export const BASE_PRICE_LOOKUP_CAP = 30;

/**
 * Open notices without attachments asked about again per collect run (late-attachments.ts), one
 * request each to the 용역 list operation with inqryDiv=2 (4 runs a day ≤ 240 of its 1,000).
 * inqryDiv=2 with bidNtceNo alone [S1] works on that operation: 30 lookups of the first run each
 * returned the one notice asked for [L3].
 */
export const LATE_ATTACHMENT_LOOKUP_CAP = 60;

/** 사전규격 (용역) item fields [S3]. */
export const PRESPEC_FIELDS = {
  no: "bfSpecRgstNo",
  /** 품명 (용역은 사업명) */
  title: "prdctClsfcNoNm",
  budget: "asignBdgtAmt",
  agency: "orderInsttNm",
  demandAgency: "rlDminsttNm",
  postedAt: "rgstDt",
  receivedAt: "rcptDt",
  changedAt: "chgDt",
  opinionCloseAt: "opninRgstClseDt",
  /** 관련 입찰공고번호 목록, comma separated without 차수 [L2]; usually "" (39 of 848 filled). */
  bidNoList: "bidNtceNoList",
  swBiz: "swBizObjYn",
  /** specDocFileUrl1..5 [M][L2]; swBizObjYn is Y/N on every stored 사전규격 [L2]. */
  specDocUrlPrefix: "specDocFileUrl",
  specDocCount: 5,
} as const;

/** 소프트웨어사업자(컴퓨터관련서비스사업) 업종코드. [T] and the demo data. */
export const SW_LICENSE_CODE = "1468";
