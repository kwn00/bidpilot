import type { Bid, Prespec, Profile, Requirement } from "../domain/types";
import { businessDayNumber, isoLocal, kstDayNumber, kstDayStart, kstParts } from "../domain/format";

// DEMO DATA — every agency, company and notice number below is fictional.
// The UI labels this data as 가상 데이터.
//
// Dates are written as business-day offsets from today (KST) so the sample
// always looks current, and converted to ISO timestamps when the set is built.
// `getDemoData()` rebuilds the set once per KST calendar day, so a long-running
// server never serves yesterday's "today". Treat the returned objects as
// read-only: they are shared between requests.

const SW_LICENSE = { code: "1468", name: "소프트웨어사업자(컴퓨터관련서비스사업)" };

/** The profile form's choices live in lib/domain/catalog.ts; kept here for older imports. */
export { KNOWN_DP_PRODUCTS, KNOWN_LICENSES } from "../domain/catalog";

/** Notices the demo workspace starts with in 관심 공고. */
export const DEMO_WATCHLIST: readonly string[] = ["b01", "b03"];

export interface DemoData {
  profile: Profile;
  bids: Bid[];
  prespecs: Prespec[];
}

/** KST date `days` calendar days from today, YYYY-MM-DD. */
function isoFromToday(now: Date, days: number): string {
  return isoLocal(kstDayStart(kstDayNumber(now) + days));
}

// ---- requirement builders (keep quotes in notice wording) -------------------

const license = (codes = ["1468"], label = "소프트웨어사업자(컴퓨터관련서비스사업) [1468]"): Requirement => ({
  id: "license",
  title: "업종(면허) 제한",
  rule: { type: "license", anyOf: codes },
  source: { kind: "api", label: "면허제한정보", quote: label },
});

const region = (allowed: string[] | "nationwide"): Requirement => ({
  id: "region",
  title: "참가 가능 지역",
  rule: { type: "region", allowed },
  source: {
    kind: "api",
    label: "참가가능지역정보",
    quote: allowed === "nationwide" ? "제한 없음(전국)" : `${allowed.join(", ")} 소재 업체`,
  },
});

const smeOnly = (article = "입찰공고문 제3조 1항"): Requirement => ({
  id: "size",
  title: "중소기업자간 경쟁",
  rule: { type: "companySize", allowed: ["micro", "small", "medium"] },
  source: {
    kind: "attachment",
    label: article,
    quote: "「중소기업제품 구매촉진 및 판로지원에 관한 법률」에 따른 중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.",
  },
});

const smallOnly = (article = "입찰공고문 제3조 1항"): Requirement => ({
  id: "size",
  title: "소기업·소상공인 제한경쟁",
  rule: { type: "companySize", allowed: ["micro", "small"] },
  source: {
    kind: "attachment",
    label: article,
    quote:
      "「중소기업제품 구매촉진 및 판로지원에 관한 법률 시행령」에 따라 추정가격 1억원 미만인 이 입찰은 「중소기업기본법」 제2조제2항에 따른 소기업 또는 「소상공인기본법」 제2조에 따른 소상공인만 참가할 수 있습니다.",
  },
});

const directProduction = (product: string, article = "입찰공고문 제3조 2항"): Requirement => ({
  id: "dp",
  title: "직접생산확인",
  rule: { type: "directProduction", product },
  source: {
    kind: "attachment",
    label: article,
    quote: `「${product}」 직접생산확인 증명서를 입찰서 제출 마감일 전일까지 발급받아 유효기간 내에 있는 자`,
  },
});

const record = (keywords: string[], minAmount: number, withinYears: number, quote: string, label = "제안요청서 Ⅳ.2 참가자격"): Requirement => ({
  id: "record",
  title: "수행 실적",
  rule: { type: "record", keywords, minAmount, withinYears },
  source: { kind: "attachment", label, quote },
});

const manual = (id: string, title: string, reason: string, label: string, quote: string): Requirement => ({
  id,
  title,
  rule: { type: "manual", reason },
  source: { kind: "attachment", label, quote },
});

// ---- seeds: the prototype's shape, with business-day offsets ----------------

type BidSeed = Omit<
  Bid,
  "source" | "estPrice" | "postedAt" | "questionAt" | "closeAt" | "openAt" | "amended" | "attachments" | "requirementsStatus"
> & {
  estPrice: number;
  postedOffset: number;
  closeOffset: number;
  openOffset: number;
  questionOffset?: number;
  amended?: { reason: string; offset: number };
};

type PrespecSeed = Omit<
  Prespec,
  "source" | "postedAt" | "opinionCloseAt" | "expectedNoticeAt" | "linkedBidIds" | "specUrls" | "estPrice"
> & {
  estPrice: number;
  postedOffset: number;
  opinionOffset: number;
  expectedNoticeOffset: number;
  linkedBidIds?: string[];
};

function seeds(now: Date): { profile: Profile; bids: BidSeed[]; prespecs: PrespecSeed[] } {
  // Years follow the viewer's calendar so the sample never looks stale.
  // Maintenance renewals posted from July onward are for next year's contract.
  const { year: Y, month } = kstParts(now);
  const C = month >= 7 ? Y + 1 : Y;
  const YY = String(Y).slice(2);
  const period = (from: number, to: number) => `${from}.1 ~ ${to}.12`;
  /** Notice numbers keep the real format in a range real notices never reach. */
  const bidNo = (n: string) => `R${YY}BK99${n}`;
  const preNo = (n: string) => `R${YY}BD99${n}`;

  const profile: Profile = {
    companyName: "㈜솔마루소프트",
    bizNo: "123-45-67890",
    size: "small",
    region: "서울",
    district: "",
    licenses: [SW_LICENSE],
    directProduction: [{ product: "정보시스템유지관리서비스", validUntil: isoFromToday(now, 240) }],
    creditGrade: "BBB0",
    records: [
      { id: "r1", title: "가람시 통합민원시스템 유지관리", agency: "가람시청", amount: 180_000_000, year: Y - 1, keywords: ["유지관리", "민원", "웹"] },
      { id: "r2", title: "다온정보진흥원 홈페이지 운영 및 유지보수", agency: "다온정보진흥원", amount: 92_000_000, year: Y - 1, keywords: ["홈페이지", "유지관리", "웹"] },
      { id: "r3", title: "솔빛교육청 학사행정시스템 기능개선", agency: "솔빛교육청", amount: 260_000_000, year: Y - 1, keywords: ["교육", "기능개선", "유지관리"] },
      { id: "r4", title: "누리보건연구원 연구데이터 포털 구축", agency: "누리보건연구원", amount: 310_000_000, year: Y - 2, keywords: ["데이터", "포털", "구축"] },
    ],
    interests: ["유지관리", "유지보수", "홈페이지", "민원", "포털", "기능개선", "데이터", "교육"],
    excludes: ["하드웨어"],
    amountMin: 30_000_000,
    amountMax: 800_000_000,
    // The demo company is judged as if it confirmed every 공통 조항: almost
    // every live notice carries them, so without these a visitor would see no
    // 참여가능 notice at all. These are facts only a company can confirm for
    // itself, so they never carry over to a real profile: the company form
    // starts them unticked while it edits this profile (CompanyForm.tsx), and
    // stored profiles never take them from here (normalizeProfile in
    // components/workspace.tsx, profileFromJson in lib/db/mappers.ts).
    declarations: ["registration", "disqualification", "conglomerate"],
  };

  const bids: BidSeed[] = [
    {
      id: "b01",
      no: bidNo("412387"),
      ord: "000",
      title: `${C}년 가람시 통합민원시스템 유지관리 용역`,
      agency: "가람시청",
      localGov: true,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 220_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: 0,
      questionOffset: 3,
      closeOffset: 6,
      openOffset: 7,
      keywords: ["유지관리", "민원", "웹"],
      summary: "통합민원시스템과 연계 시스템 12종의 연간 유지관리. 우리 회사가 수행 중인 사업의 후속 공고입니다.",
      scope: ["통합민원·전자결재 연계 12개 시스템 장애 대응(SLA 4시간)", "월 1회 정기점검과 보안 취약점 조치", "법령·서식 개정에 따른 기능개선 연 20건 이내", "상주 1명, 비상주 2명"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        record(["유지관리"], 100_000_000, 3, "공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 수행 실적이 있는 자"),
      ],
      competition: {
        incumbent: { name: "㈜솔마루소프트", period: period(C - 2, C - 1), amount: 180_000_000, years: 2 },
        pastBidders: [3, 4, 4, 5, 3],
        techScores: [
          { winner: 84.6, runnerUp: 83.9 },
          { winner: 82.1, runnerUp: 81.8 },
          { winner: 85.3, runnerUp: 82.2 },
          { winner: 83.4, runnerUp: 83.1 },
          { winner: 81.9, runnerUp: 80.2 },
          { winner: 84.0, runnerUp: 83.7 },
        ],
      },
    },
    {
      id: "b02",
      no: bidNo("413022"),
      ord: "000",
      title: "다온정보진흥원 대표 홈페이지 통합 운영 및 유지보수",
      agency: "다온정보진흥원",
      localGov: false,
      workType: "일반용역",
      method: "qualification",
      estPrice: 98_000_000,
      basePrice: 107_800_000,
      lowerRate: 89.995,
      postedOffset: -1,
      closeOffset: 4,
      openOffset: 4,
      keywords: ["홈페이지", "유지관리", "웹", "웹접근성"],
      summary: "대표 홈페이지와 하위 사이트 4종의 운영, 콘텐츠 갱신, 웹 접근성 인증 유지.",
      scope: ["대표 및 하위 사이트 4종 운영·콘텐츠 갱신", "웹 접근성 품질인증 유지 심사 대응", "월간 운영 보고와 통계 분석"],
      requirements: [license(), region("nationwide"), smallOnly(), directProduction("정보시스템유지관리서비스")],
      competition: {
        incumbent: { name: "㈜도담웹웍스", period: period(C - 2, C - 1), amount: 94_000_000, years: 2 },
        pastBidders: [41, 57, 49, 63, 52],
        assessRates: [99.62, 100.41, 99.87, 100.12, 99.35, 100.58, 99.94, 100.03, 99.71, 100.27, 99.48, 100.66, 99.83, 100.09, 99.58, 100.34, 99.91, 100.18, 99.66, 100.47, 99.79, 100.01, 99.43, 100.22],
      },
    },
    {
      id: "b03",
      no: bidNo("409871"),
      ord: "001",
      title: "솔빛교육청 학사행정시스템 기능개선 및 유지관리",
      agency: "솔빛교육청",
      localGov: true,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 340_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -3,
      questionOffset: 2,
      closeOffset: 9,
      openOffset: 10,
      amended: { reason: "제안서 평가 일정 변경(정정공고)", offset: -1 },
      keywords: ["교육", "기능개선", "유지관리"],
      summary: "학사행정시스템 기능개선 30건과 1년 유지관리. 사전규격 단계에서 의견이 반영된 공고입니다.",
      scope: ["학적·성적 모듈 기능개선 30건", "교육청 내부망 연계 장애 대응", "개인정보 영향평가 후속 조치"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        record(["교육", "학사"], 200_000_000, 5, "최근 5년 이내 교육행정 분야 정보시스템 구축 또는 유지관리 실적(단일 2억원 이상)"),
      ],
      competition: {
        incumbent: { name: "㈜배움결정보", period: `${C - 2}.3 ~ ${C - 1}.12`, amount: 310_000_000, years: 2 },
        pastBidders: [5, 6, 4, 7],
        techScores: [
          { winner: 86.2, runnerUp: 84.9 },
          { winner: 83.8, runnerUp: 83.5 },
          { winner: 85.1, runnerUp: 82.7 },
          { winner: 84.4, runnerUp: 84.0 },
        ],
      },
      prespecId: "p01",
    },
    {
      id: "b05",
      no: bidNo("414406"),
      ord: "000",
      title: "새봄문화재단 누리집 운영 유지관리",
      agency: "새봄문화재단",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 62_000_000,
      basePrice: 68_200_000,
      lowerRate: 89.745,
      postedOffset: 0,
      closeOffset: 5,
      openOffset: 5,
      keywords: ["홈페이지", "유지관리", "문화"],
      summary: "재단 누리집과 공연 예매 연계 페이지의 운영. 서울 소재 업체로 지역이 제한됩니다.",
      scope: ["누리집 운영과 게시판 관리", "공연 예매 연계 페이지 유지보수", "분기별 보안 점검"],
      requirements: [license(), region(["서울"]), smallOnly(), directProduction("정보시스템유지관리서비스")],
      competition: {
        pastBidders: [38, 44, 51],
        assessRates: [99.11, 100.92, 99.74, 100.38, 98.86, 101.24, 99.95, 100.61, 99.42, 100.07, 99.28, 100.83, 99.66, 101.02],
      },
    },
    {
      id: "b04",
      no: bidNo("410555"),
      ord: "000",
      title: "미르기술평가원 평가관리시스템 운영 유지보수",
      agency: "미르기술평가원",
      localGov: false,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 460_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -2,
      questionOffset: 1,
      closeOffset: 7,
      openOffset: 8,
      keywords: ["유지관리", "평가", "운영"],
      summary: "과제 평가관리시스템 운영과 유지보수. 실적 기준 금액이 높아 실적 인정 범위 확인이 필요합니다.",
      scope: ["평가위원 관리·전자평가 모듈 운영", "연 2회 평가 시즌 집중 지원", "클라우드 이전 사전 컨설팅"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        record(["유지관리"], 300_000_000, 3, "최근 3년 이내 단일 계약 3억원 이상의 정보시스템 운영 또는 유지관리 실적"),
      ],
      competition: {
        incumbent: { name: "㈜너울아이티", period: period(C - 3, C - 1), amount: 440_000_000, years: 3 },
        pastBidders: [6, 8, 7],
        techScores: [
          { winner: 87.1, runnerUp: 83.2 },
          { winner: 86.4, runnerUp: 84.8 },
          { winner: 85.9, runnerUp: 85.6 },
        ],
      },
    },
    {
      id: "b06",
      no: bidNo("411739"),
      ord: "000",
      title: "한빛도 통합데이터플랫폼 고도화",
      agency: "한빛도청",
      localGov: true,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 780_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -4,
      questionOffset: 2,
      closeOffset: 11,
      openOffset: 12,
      keywords: ["데이터", "플랫폼", "고도화", "포털"],
      summary: "도 통합데이터플랫폼의 수집·시각화 기능 고도화. 공동수급 구성 조건을 확인해야 합니다.",
      scope: ["데이터 수집 파이프라인 32종 추가", "시각화 대시보드 개편", "개방 API 게이트웨이 구축"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        record(["데이터", "플랫폼"], 500_000_000, 5, "최근 5년 이내 데이터 플랫폼 구축 실적(단일 5억원 이상, 공동수급 시 대표사 기준)"),
        manual(
          "joint",
          "공동수급 조건",
          "공동수급 시 대표사 지분 51% 이상과 구성원 수 제한이 있어 컨소시엄 구성안을 확인해야 함",
          "입찰공고문 제5조",
          "공동계약은 공동이행방식으로 하며, 대표사 지분율은 51% 이상, 구성원은 대표사 포함 3개사 이내로 합니다.",
        ),
      ],
      competition: {
        pastBidders: [4, 5, 3],
        techScores: [
          { winner: 85.7, runnerUp: 85.1 },
          { winner: 84.2, runnerUp: 82.0 },
          { winner: 86.0, runnerUp: 85.8 },
        ],
      },
    },
    {
      id: "b07",
      no: bidNo("412910"),
      ord: "000",
      title: "누리보건연구원 연구관리시스템 기능개선",
      agency: "누리보건연구원",
      localGov: false,
      workType: "일반용역",
      method: "qualification",
      estPrice: 160_000_000,
      basePrice: 176_000_000,
      lowerRate: 89.995,
      postedOffset: -1,
      closeOffset: 3,
      openOffset: 3,
      urgent: true,
      keywords: ["기능개선", "연구", "데이터"],
      summary: "연구과제 관리시스템 기능개선. 긴급공고라 준비 기간이 짧고 투입인력 자격 확인이 필요합니다.",
      scope: ["과제 협약·정산 모듈 기능개선 18건", "연구데이터 포털 연계", "하자보수 12개월"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        manual(
          "staff",
          "투입인력 자격",
          "투입인력 자격 요건은 프로필에 인력 정보가 없어 판단할 수 없음",
          "제안요청서 Ⅴ.1 투입인력",
          "사업 수행 인력 중 정보처리기사 이상 자격 보유자를 2인 이상 투입하여야 합니다.",
        ),
      ],
      competition: {
        incumbent: { name: "㈜이음결데이터", period: `${C - 1}.2 ~ ${C - 1}.12`, amount: 150_000_000, years: 1 },
        pastBidders: [28, 35, 31],
        assessRates: [99.83, 100.26, 99.51, 100.44, 99.97, 100.12, 99.69, 100.31, 99.88, 100.05, 99.57, 100.39],
      },
    },
    {
      id: "b08",
      no: bidNo("413577"),
      ord: "002",
      title: "바다숲해양연구소 해양관측 데이터포털 유지관리",
      agency: "바다숲해양연구소",
      localGov: false,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 290_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -2,
      closeOffset: 5,
      openOffset: 6,
      amended: { reason: "제안서 제출 마감일 연장(정정공고)", offset: 0 },
      keywords: ["데이터", "포털", "유지관리", "해양"],
      summary: "해양관측 데이터포털 유지관리. 해양·기상 분야 실적을 요구해 실적 인정 여부 확인이 필요합니다.",
      scope: ["관측자료 수집 연계 24종 유지", "공개 포털 성능 개선", "재난 대응 상황판 운영 지원"],
      requirements: [
        license(),
        region("nationwide"),
        smeOnly(),
        directProduction("정보시스템유지관리서비스"),
        record(["해양", "기상"], 0, 3, "최근 3년 이내 해양 또는 기상 분야 데이터 시스템 수행 실적 1건 이상(금액 무관)"),
      ],
      competition: {
        incumbent: { name: "㈜물마루데이터", period: period(C - 2, C - 1), amount: 270_000_000, years: 2 },
        pastBidders: [3, 4, 3],
        techScores: [
          { winner: 81.5, runnerUp: 79.8 },
          { winner: 83.0, runnerUp: 82.2 },
          { winner: 80.6, runnerUp: 78.1 },
        ],
      },
    },
    {
      id: "b09",
      no: bidNo("410213"),
      ord: "000",
      title: "한빛도 공공와이파이 통신망 유지보수",
      agency: "한빛도청",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 190_000_000,
      basePrice: 209_000_000,
      lowerRate: 89.745,
      postedOffset: -3,
      closeOffset: 6,
      openOffset: 6,
      keywords: ["통신망", "와이파이", "유지보수"],
      summary: "도내 공공와이파이 AP와 통신망 유지보수. 정보통신공사업 등록이 필요합니다.",
      scope: ["AP 620대 장애 대응", "회선 품질 측정", "노후 장비 교체"],
      requirements: [license(["0036"], "정보통신공사업 [0036]"), region(["강원"])],
      competition: { pastBidders: [22, 30, 26] },
    },
    {
      id: "b10",
      no: bidNo("411084"),
      ord: "000",
      title: "하늬도시공사 시설관리시스템 유지관리",
      agency: "하늬도시공사",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 85_000_000,
      basePrice: 93_500_000,
      lowerRate: 89.745,
      postedOffset: -1,
      closeOffset: 4,
      openOffset: 4,
      keywords: ["유지관리", "시설관리"],
      summary: "공사 시설관리시스템 유지관리. 부산 소재 업체로 지역이 제한됩니다.",
      scope: ["시설물 점검 앱 유지보수", "민원 연계 모듈 장애 대응"],
      requirements: [license(), region(["부산"]), smallOnly(), directProduction("정보시스템유지관리서비스")],
      competition: { pastBidders: [17, 21, 19] },
    },
    {
      id: "b11",
      no: bidNo("412655"),
      ord: "000",
      title: "다온정보진흥원 차세대 통합인증시스템 구축",
      agency: "다온정보진흥원",
      localGov: false,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 690_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -2,
      closeOffset: 10,
      openOffset: 11,
      keywords: ["구축", "인증", "보안"],
      summary: "통합인증(SSO) 시스템 신규 구축. 정보시스템개발서비스 직접생산확인이 필요합니다.",
      scope: ["SSO·MFA 신규 구축", "기관 시스템 14종 연계"],
      requirements: [license(), region("nationwide"), smeOnly(), directProduction("정보시스템개발서비스")],
      competition: {
        pastBidders: [5, 6],
        techScores: [
          { winner: 86.8, runnerUp: 85.2 },
          { winner: 84.9, runnerUp: 84.7 },
        ],
      },
    },
    {
      id: "b12",
      no: bidNo("413190"),
      ord: "000",
      title: "미르기술평가원 전산장비 통합유지보수(하드웨어 포함)",
      agency: "미르기술평가원",
      localGov: false,
      workType: "일반용역",
      method: "qualification",
      estPrice: 240_000_000,
      basePrice: 264_000_000,
      lowerRate: 89.995,
      postedOffset: -1,
      closeOffset: 5,
      openOffset: 5,
      keywords: ["하드웨어", "유지보수", "서버"],
      summary: "서버·스토리지·네트워크 장비 통합 유지보수.",
      scope: ["서버 86대, 스토리지 6식 유지보수"],
      requirements: [license(), region("nationwide")],
      competition: { pastBidders: [12, 15] },
    },
    {
      id: "b13",
      no: bidNo("409512"),
      ord: "000",
      title: "라온산업진흥재단 기업지원 플랫폼 운영 및 고도화",
      agency: "라온산업진흥재단",
      localGov: true,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 520_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -4,
      closeOffset: 8,
      openOffset: 9,
      keywords: ["플랫폼", "운영", "고도화"],
      summary: "기업지원 플랫폼 운영과 기능 고도화. 고도화 비중이 커 정보시스템개발서비스 직접생산확인을 요구합니다.",
      scope: ["지원사업 신청·심사 모듈 운영", "기업 데이터 연계 고도화"],
      requirements: [license(), region("nationwide"), smeOnly(), directProduction("정보시스템개발서비스")],
      competition: {
        pastBidders: [4, 3],
        techScores: [{ winner: 85.2, runnerUp: 84.1 }],
      },
    },
    {
      id: "b14",
      no: bidNo("412018"),
      ord: "000",
      title: "가온역사박물관 전시안내 키오스크 콘텐츠 유지보수",
      agency: "가온역사박물관",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 45_000_000,
      basePrice: 49_500_000,
      lowerRate: 89.745,
      postedOffset: 0,
      closeOffset: 4,
      openOffset: 4,
      keywords: ["키오스크", "콘텐츠", "유지보수"],
      summary: "전시안내 키오스크 콘텐츠와 앱 유지보수. 대구 소재 업체로 지역이 제한됩니다.",
      scope: ["키오스크 12대 콘텐츠 갱신", "전시 안내 앱 유지보수"],
      requirements: [license(), region(["대구"]), smallOnly()],
      competition: { pastBidders: [14, 19] },
    },
    {
      id: "b15",
      no: bidNo("410977"),
      ord: "000",
      title: "솔빛교육청 원격수업 지원시스템 구축",
      agency: "솔빛교육청",
      localGov: true,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 610_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -3,
      closeOffset: 9,
      openOffset: 10,
      keywords: ["교육", "구축", "원격수업"],
      summary: "원격수업 지원시스템 신규 구축. 정보시스템개발서비스 직접생산확인이 필요합니다.",
      scope: ["실시간 수업 모듈 구축", "학습관리시스템 연계"],
      requirements: [license(), region("nationwide"), smeOnly(), directProduction("정보시스템개발서비스")],
      competition: {
        pastBidders: [7, 6],
        techScores: [{ winner: 85.6, runnerUp: 85.0 }],
      },
    },
    {
      id: "b16",
      no: bidNo("413844"),
      ord: "000",
      title: "가람시 하수처리장 원격감시 통신설비 유지보수 용역",
      agency: "가람시청",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 130_000_000,
      basePrice: 143_000_000,
      lowerRate: 89.745,
      postedOffset: -1,
      closeOffset: 5,
      openOffset: 5,
      keywords: ["통신설비", "원격감시"],
      summary: "하수처리장 원격감시 설비 통신 구간 정비. 정보통신공사업 등록이 필요합니다.",
      scope: ["원격감시 통신구간 정비", "현장 장비 점검"],
      requirements: [license(["0036"], "정보통신공사업 [0036]"), region(["경기"])],
      competition: { pastBidders: [9, 13] },
    },
    {
      id: "b17",
      no: bidNo("411502"),
      ord: "000",
      title: "누리보건연구원 차세대 연구정보 통합시스템 구축",
      agency: "누리보건연구원",
      localGov: false,
      workType: "일반용역",
      method: "negotiation",
      estPrice: 1_850_000_000,
      ratio: { tech: 90, price: 10 },
      postedOffset: -4,
      closeOffset: 12,
      openOffset: 13,
      keywords: ["구축", "연구", "데이터", "포털"],
      summary: "연구정보 통합시스템 차세대 구축. 신규 개발 사업이라 정보시스템개발서비스 직접생산확인이 필요합니다.",
      scope: ["연구정보 통합 DB 재구축", "연구자 포털 신규 개발"],
      requirements: [license(), region("nationwide"), smeOnly(), directProduction("정보시스템개발서비스")],
      competition: {
        pastBidders: [3],
        techScores: [{ winner: 86.1, runnerUp: 84.3 }],
      },
    },
    {
      id: "b18",
      no: bidNo("414115"),
      ord: "000",
      title: "하늬도시공사 임대주택 관리시스템 운영",
      agency: "하늬도시공사",
      localGov: true,
      workType: "일반용역",
      method: "qualification",
      estPrice: 92_000_000,
      basePrice: 101_200_000,
      lowerRate: 89.745,
      postedOffset: 0,
      closeOffset: 5,
      openOffset: 5,
      keywords: ["운영", "유지관리", "주택"],
      summary: "임대주택 관리시스템 운영. 부산 소재 업체로 지역이 제한됩니다.",
      scope: ["입주자 관리 모듈 운영", "임대료 고지 연계"],
      requirements: [license(), region(["부산"]), smallOnly(), directProduction("정보시스템유지관리서비스")],
      competition: { pastBidders: [20, 24] },
    },
  ];

  const prespecs: PrespecSeed[] = [
    {
      id: "p04",
      no: preNo("031742"),
      title: "한빛도 도민참여 플랫폼 유지관리",
      agency: "한빛도청",
      estPrice: 190_000_000,
      postedOffset: -2,
      opinionOffset: 1,
      expectedNoticeOffset: 6,
      keywords: ["유지관리", "포털", "민원"],
      highlights: ["상주 인력 1명 요구", "웹 접근성 인증 유지 포함", "과업 범위에 신규 모바일 앱 1종 포함"],
      incumbent: "㈜새길로정보",
    },
    {
      id: "p02",
      no: preNo("031518"),
      title: "가람시 스마트경로당 관리시스템 운영",
      agency: "가람시청",
      estPrice: 120_000_000,
      postedOffset: -1,
      opinionOffset: 3,
      expectedNoticeOffset: 8,
      keywords: ["운영", "유지관리"],
      highlights: ["경로당 210곳 단말 관리", "콜센터 연계 장애 접수", "중소기업자간 경쟁 예상"],
      incumbent: "㈜새길로정보",
    },
    {
      id: "p03",
      no: preNo("031966"),
      title: "누리보건연구원 대표 누리집 개편 및 운영",
      agency: "누리보건연구원",
      estPrice: 280_000_000,
      postedOffset: 0,
      opinionOffset: 5,
      expectedNoticeOffset: 12,
      keywords: ["홈페이지", "포털", "유지관리"],
      highlights: ["대표 누리집 전면 개편", "개편 후 10개월 운영 포함", "우리 회사 수행 기관(연구데이터 포털 구축)"],
    },
    {
      id: "p01",
      no: preNo("030874"),
      title: "솔빛교육청 학사행정시스템 기능개선 및 유지관리",
      agency: "솔빛교육청",
      estPrice: 340_000_000,
      postedOffset: -12,
      opinionOffset: -7,
      expectedNoticeOffset: -3,
      keywords: ["교육", "기능개선", "유지관리"],
      highlights: ["본공고로 전환됨"],
      linkedBidIds: ["b03"],
    },
  ];

  return { profile, bids, prespecs };
}

// ---- offsets → ISO timestamps ------------------------------------------------

/** Typical 나라장터 wall-clock times (KST) for each kind of date. */
const TIMES = {
  posted: [9, 30],
  amended: [14, 0],
  question: [18, 0],
  close: [10, 0],
  open: [11, 0],
  opinion: [18, 0],
  expected: [10, 0],
} as const;

function build(now: Date): DemoData {
  const at = (offset: number, [h, m]: readonly [number, number]) =>
    kstDayStart(businessDayNumber(offset, now), h, m).toISOString();
  // Things that already happened never sit in the future, even early in the morning.
  const past = (offset: number, time: readonly [number, number]) => {
    const iso = at(offset, time);
    return offset <= 0 && Date.parse(iso) > now.getTime() ? now.toISOString() : iso;
  };

  const s = seeds(now);
  const bids: Bid[] = s.bids.map(
    ({ postedOffset, closeOffset, openOffset, questionOffset, amended, ...rest }): Bid => ({
      ...rest,
      source: "demo",
      postedAt: past(postedOffset, TIMES.posted),
      questionAt: questionOffset === undefined ? undefined : at(questionOffset, TIMES.question),
      closeAt: at(closeOffset, TIMES.close),
      openAt: at(openOffset, TIMES.open),
      amended: amended ? { reason: amended.reason, at: past(amended.offset, TIMES.amended) } : undefined,
      attachments: [],
      requirementsStatus: "extracted",
    }),
  );
  const prespecs: Prespec[] = s.prespecs.map(
    ({ postedOffset, opinionOffset, expectedNoticeOffset, linkedBidIds, ...rest }): Prespec => ({
      ...rest,
      source: "demo",
      postedAt: past(postedOffset, TIMES.posted),
      opinionCloseAt: at(opinionOffset, TIMES.opinion),
      expectedNoticeAt: at(expectedNoticeOffset, TIMES.expected),
      linkedBidIds: linkedBidIds ?? [],
      specUrls: [],
    }),
  );
  return { profile: s.profile, bids, prespecs };
}

let memo: { day: number; data: DemoData } | null = null;

/** The demo set as of `now`, rebuilt once per KST calendar day. */
export function getDemoData(now: Date = new Date()): DemoData {
  const day = kstDayNumber(now);
  if (memo?.day !== day) memo = { day, data: build(now) };
  return memo.data;
}

/** True for the id of a fictional demo notice ("b01"); live ids never take this form. */
export function isDemoBidId(id: string): boolean {
  return getDemoData().bids.some((b) => b.id === id);
}

/** The fictional company the demo is matched against (㈜솔마루소프트). */
export function demoProfile(now: Date = new Date()): Profile {
  return getDemoData(now).profile;
}
