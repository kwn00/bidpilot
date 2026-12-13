// The 업종 and 직접생산확인 세부품명 a company can pick in its profile, and the
// 세부품명 the direct-production check knows by name. Pure data, shared by the
// profile form (app/company) and the eligibility engine (match.ts, products.ts).
//
// Names follow how 나라장터 writes them: 업종 as in 면허제한정보
// ("소프트웨어사업자(컴퓨터관련서비스사업)/1468"), 세부품명 as in 직접생산확인
// requirements of SW notices (December 2026: 정보시스템유지관리서비스 in about 1,200
// notices, 소프트웨어유지및지원서비스 about 130, 정보시스템개발서비스 about 110, ...).

import type { LicenseHolding } from "./types";

/** 업종 the profile form offers, the SW ones first. */
export const KNOWN_LICENSES: readonly LicenseHolding[] = [
  { code: "1468", name: "소프트웨어사업자(컴퓨터관련서비스사업)" },
  { code: "0036", name: "정보통신공사업" },
  { code: "1426", name: "소프트웨어사업자(패키지소프트웨어개발.공급사업)" },
  { code: "1469", name: "소프트웨어사업자(디지털콘텐츠개발서비스사업)" },
  { code: "1470", name: "소프트웨어사업자(데이터베이스제작및검색서비스사업)" },
  { code: "6146", name: "정보시스템 감리법인" },
  { code: "6526", name: "보안관제전문업체" },
  { code: "1542", name: "정보보호 전문서비스 기업" },
  { code: "6527", name: "이러닝콘텐츠업" },
  { code: "6529", name: "이러닝서비스업" },
  { code: "1458", name: "기간통신사업" },
  { code: "0037", name: "전기공사업" },
  { code: "1172", name: "근로자파견사업" },
];

/** 직접생산확인 세부품명 the profile form offers, the most required first. */
export const KNOWN_DP_PRODUCTS: readonly string[] = [
  "정보시스템유지관리서비스",
  "소프트웨어유지및지원서비스",
  "정보시스템개발서비스",
  "패키지소프트웨어개발및도입서비스",
  "정보인프라구축서비스",
  "인터넷지원개발서비스",
  "데이터처리서비스",
  "빅데이터분석서비스",
  "공간정보DB구축서비스",
  "운영위탁서비스",
  "정보시스템감리서비스",
];
