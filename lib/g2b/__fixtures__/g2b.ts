// Test fixtures shaped like 나라장터 OpenAPI responses (spec.ts [S1][S2][S3]).
// Notice numbers and file URLs are fictional; agency names are ordinary public
// bodies used only to exercise the local-government heuristic.

import type { G2bItem } from "../envelope";

export const okEnvelope = (items: G2bItem[], totalCount = items.length, pageNo = 1, numOfRows = 999) =>
  JSON.stringify({
    response: {
      header: { resultCode: "00", resultMsg: "정상" },
      body: { items, numOfRows, pageNo, totalCount },
    },
  });

export const errorEnvelope = (resultCode: string, resultMsg: string) =>
  JSON.stringify({ response: { header: { resultCode, resultMsg } } });

/** Error body wrapped under another top-level key, as 조달청 services sometimes answer. */
export const wrappedErrorEnvelope = (resultCode: string, resultMsg: string) =>
  JSON.stringify({ "nkoneps.com.response.ResponseError": { header: { resultCode, resultMsg } } });

export const gatewayXmlError = (code: string, authMsg: string) =>
  `<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>${authMsg}</returnAuthMsg><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;

/** 협상 (배점 90 : 10), 지자체(수요기관 수원시), 정보화사업, two attachments. */
export const ITEM_NEGOTIATION: G2bItem = {
  bidNtceNo: "R26BK90000101",
  bidNtceOrd: "000",
  reNtceYn: "N",
  rgstTyNm: "조달청 또는 나라장터 자체 공고건",
  ntceKindNm: "등록공고",
  bidNtceDt: "2026-11-29 10:12:00",
  bidNtceNm: "2027년 통합민원시스템 유지관리 용역",
  ntceInsttNm: "경기도 수원시",
  dminsttNm: "경기도 수원시",
  bidMethdNm: "전자입찰",
  cntrctCnclsMthdNm: "제한경쟁",
  sucsfbidMthdNm: "협상에의한계약",
  bidClseDt: "2026-12-09 10:00:00",
  opengDt: "2026-12-09 11:00:00",
  presmptPrce: "181818182",
  asignBdgtAmt: "200000000",
  sucsfbidLwltRate: "",
  techAbltEvlRt: "90",
  bidPrceEvlRt: "10",
  srvceDivNm: "일반용역",
  infoBizYn: "Y",
  ntceSpecDocUrl1: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-1",
  ntceSpecFileNm1: "입찰공고문.hwpx",
  ntceSpecDocUrl2: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-2",
  ntceSpecFileNm2: "제안요청서.pdf",
  ntceSpecDocUrl3: "",
  ntceSpecFileNm3: "",
  bidNtceDtlUrl: "https://www.g2b.go.kr/link/PNPE027_01/single/?bidPbancNo=R26BK90000101&bidPbancOrd=000",
  chgDt: "",
  chgNtceRsn: "",
  bfSpecRgstNo: "R26BD90000011",
  rgstDt: "2026-11-29 10:12:00",
};

/** 적격심사, national agency, 변경공고 차수 001. */
export const ITEM_QUALIFICATION_CHANGED: G2bItem = {
  bidNtceNo: "R26BK90000202",
  bidNtceOrd: "001",
  ntceKindNm: "변경공고",
  bidNtceDt: "2026-11-28 15:00:00",
  bidNtceNm: "기관 홈페이지 운영 및 유지보수",
  ntceInsttNm: "조달청 서울지방조달청",
  dminsttNm: "국토교통부 국토지리정보원",
  cntrctCnclsMthdNm: "일반경쟁",
  sucsfbidMthdNm: "적격심사(용역)",
  bidClseDt: "2026-12-04 10:00:00",
  opengDt: "2026-12-04 11:00:00",
  presmptPrce: 90909091,
  asignBdgtAmt: 100000000,
  sucsfbidLwltRate: "87.745",
  techAbltEvlRt: "",
  bidPrceEvlRt: "",
  infoBizYn: "N",
  chgDt: "2026-11-29 16:40:12",
  chgNtceRsn: "입찰마감일시 연장",
};

/** Not SW: no keyword, not 정보화사업, a non-SW license. Dropped. */
export const ITEM_NOT_SW: G2bItem = {
  bidNtceNo: "R26BK90000303",
  bidNtceOrd: "000",
  ntceKindNm: "등록공고",
  bidNtceDt: "2026-11-29 09:00:00",
  bidNtceNm: "청사 청소 및 경비 용역",
  ntceInsttNm: "한국농어촌공사",
  dminsttNm: "한국농어촌공사",
  cntrctCnclsMthdNm: "일반경쟁",
  sucsfbidMthdNm: "적격심사",
  bidClseDt: "2026-12-07 10:00:00",
  opengDt: "2026-12-07 11:00:00",
  presmptPrce: "50000000",
  infoBizYn: "N",
};

/** Title without SW keywords, but 면허제한 1468 makes it SW. Urgent. */
export const ITEM_SW_BY_LICENSE: G2bItem = {
  bidNtceNo: "R26BK90000404",
  bidNtceOrd: "000",
  ntceKindNm: "긴급공고",
  bidNtceDt: "2026-11-30 08:30:00",
  bidNtceNm: "[긴급] 2027년 업무환경 개선 용역",
  ntceInsttNm: "부산광역시교육청",
  dminsttNm: "부산광역시교육청",
  cntrctCnclsMthdNm: "제한경쟁",
  sucsfbidMthdNm: "2단계 경쟁",
  bidClseDt: "2026-12-03 10:00:00",
  opengDt: "2026-12-03 11:00:00",
  presmptPrce: "0",
  infoBizYn: "N",
};

/** Cancelled notice. */
export const ITEM_CANCELLED: G2bItem = {
  bidNtceNo: "R26BK90000505",
  bidNtceOrd: "000",
  ntceKindNm: "취소공고",
  bidNtceDt: "2026-11-27 14:00:00",
  bidNtceNm: "데이터 플랫폼 고도화 사업",
  ntceInsttNm: "광주광역시 북구",
  dminsttNm: "광주광역시 북구",
  cntrctCnclsMthdNm: "제한경쟁",
  sucsfbidMthdNm: "협상에의한계약",
  bidClseDt: "2026-12-08 10:00:00",
  opengDt: "2026-12-08 11:00:00",
  presmptPrce: "450000000",
  chgDt: "2026-11-29 11:00:00",
  chgNtceRsn: "사업계획 변경",
};

export const LICENSE_ROWS: G2bItem[] = [
  { bidNtceNo: "R26BK90000101", bidNtceOrd: "000", lmtGrpNo: "1", lcnsLmtNm: "소프트웨어사업자(컴퓨터관련서비스사업)/1468", permsnIndstrytyList: "" },
  { bidNtceNo: "R26BK90000202", bidNtceOrd: "001", lmtGrpNo: "1", lcnsLmtNm: "소프트웨어사업자(컴퓨터관련서비스사업)/1468", permsnIndstrytyList: "정보통신공사업/0036" },
  { bidNtceNo: "R26BK90000303", bidNtceOrd: "000", lmtGrpNo: "1", lcnsLmtNm: "경비업/9901", permsnIndstrytyList: "" },
  { bidNtceNo: "R26BK90000404", bidNtceOrd: "000", lmtGrpNo: "1", lcnsLmtNm: "소프트웨어사업자(컴퓨터관련서비스사업)/1468", permsnIndstrytyList: "" },
  { bidNtceNo: "R26BK90000404", bidNtceOrd: "000", lmtGrpNo: "2", lcnsLmtNm: "정보통신공사업/0036", permsnIndstrytyList: "" },
];

export const REGION_ROWS: G2bItem[] = [
  { bidNtceNo: "R26BK90000101", bidNtceOrd: "000", prtcptPsblRgnNm: "경기도" },
  { bidNtceNo: "R26BK90000505", bidNtceOrd: "000", prtcptPsblRgnNm: "광주광역시" },
  { bidNtceNo: "R26BK90000505", bidNtceOrd: "000", prtcptPsblRgnNm: "전라남도" },
  { bidNtceNo: "R26BK90000404", bidNtceOrd: "000", prtcptPsblRgnNm: "부산광역시 해운대구" },
];

export const PRESPEC_ITEMS: G2bItem[] = [
  {
    bfSpecRgstNo: "R26BD90000011",
    prdctClsfcNoNm: "2027년 통합민원시스템 유지관리 용역",
    asignBdgtAmt: "200000000",
    orderInsttNm: "경기도 수원시",
    rlDminsttNm: "경기도 수원시",
    rgstDt: "2026-11-20 13:00:00",
    opninRgstClseDt: "2026-11-27 18:00:00",
    rcptDt: "2026-11-20 13:00:00",
    bidNtceNoList: "R26BK90000101",
    swBizObjYn: "Y",
    specDocFileUrl1: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-P1",
    specDocFileUrl2: "",
  },
  {
    bfSpecRgstNo: "R26BD90000022",
    prdctClsfcNoNm: "청사 냉난방기 교체",
    asignBdgtAmt: "30000000",
    orderInsttNm: "한국농어촌공사",
    rgstDt: "2026-11-29 09:00:00",
    opninRgstClseDt: "2026-12-04 18:00:00",
    swBizObjYn: "N",
  },
];
