// Domain model for BidPilot.
// Field names follow the procurement concepts, not any one API, so the same
// engine runs on the fictional demo data and on collected 나라장터 data.
// Pure types only: no I/O, safe to import from server and client code.

/** `other` covers every 계약방법 the price tools do not model (e.g. 2단계, 제한 없는 최저가). */
export type ContractMethod = "negotiation" | "qualification" | "other";

export type Verdict = "go" | "check" | "no";
export type CheckStatus = "pass" | "fail" | "unknown";

export type CompanySize = "micro" | "small" | "medium" | "large";

/** Where a record came from: collected from 공공데이터포털, or the fictional demo set. */
export type DataOrigin = "live" | "demo";

/**
 * How far the eligibility requirements of a notice have been read.
 * - `pending`: collected, attachments not read yet
 * - `api_only`: only structured OpenAPI fields (업종, 지역) are known
 * - `extracted`: attachments were read and structured
 * - `failed`: reading the attachments failed
 * - `unsupported`: the attachments are in a format we cannot read, or there are none
 */
export type RequirementsStatus = "pending" | "api_only" | "extracted" | "failed" | "unsupported";

/** Where a requirement was read from. `api` = a structured OpenAPI field,
 * `attachment` = text extracted from the notice or RFP file. */
export interface ReqSource {
  kind: "api" | "attachment";
  /** e.g. "면허제한정보", "입찰공고문 제4조" */
  label: string;
  /** The original wording, quoted. */
  quote: string;
}

/**
 * 공통 조항: clauses that nearly every notice repeats and that say nothing
 * about this notice in particular (see GENERAL_CLAUSES in match.ts).
 * - `registration`: 나라장터(조달청) 입찰참가자격 등록, 전자조달 이용자 등록, and the
 *   general 경쟁입찰 참가자격 of the 국가·지방계약법 시행령 (사업자등록 and the like);
 *   never a specific 업종 or 면허
 * - `disqualification`: 부정당업자 입찰참가자격 제한 and 조세포탈 등 유죄판결, grounds
 *   that hold for the company as a whole. Limits that depend on the ordering
 *   agency (이해충돌방지법 수의계약 제한, 수의계약 배제사유) stay manual.
 * - `conglomerate`: 대기업, 상호출자제한기업집단 소속, 대기업과 지배·종속 관계; settled
 *   by the declaration only for a 중소기업 profile (match.ts)
 * - `jointBanned`: 공동수급(공동계약) 불가: only a solo bid is allowed
 * - `swBusiness`: 소프트웨어사업자 신고 in general (소프트웨어 진흥법), no 사업 구분 named
 */
export type GeneralClause = "registration" | "disqualification" | "conglomerate" | "jointBanned" | "swBusiness";

/** The 공통 조항 a company confirms once in its profile instead of on every notice. */
export type Declaration = "registration" | "disqualification" | "conglomerate";

export type RequirementRule =
  | { type: "license"; anyOf: string[] }
  /**
   * An 업종 condition whose exact meaning is unclear (several 업종 listed as
   * separate limits, or a document that words them differently from the API):
   * holding every listed code settles it; otherwise it stays 확인필요 with `reason`.
   */
  | { type: "licenseCheck"; codes: string[]; reason: string }
  | { type: "region"; allowed: string[] | "nationwide" }
  | { type: "companySize"; allowed: CompanySize[] }
  | { type: "directProduction"; product: string }
  | { type: "record"; keywords: string[]; minAmount: number; withinYears: number }
  | { type: "credit"; minGrade: string }
  | { type: "general"; clause: GeneralClause }
  | { type: "manual"; reason: string };

export interface Requirement {
  /** Unique within one notice (used as a React key). */
  id: string;
  title: string;
  rule: RequirementRule;
  source: ReqSource;
}

export interface Incumbent {
  name: string;
  /** e.g. "2026.1 ~ 2026.12" */
  period: string;
  amount: number;
  /** How many consecutive years the same company has held it. */
  years: number;
}

/** Competition context. Every field is optional: live notices have none until 낙찰정보 is collected. */
export interface Competition {
  incumbent?: Incumbent;
  /** Bidder counts on comparable past notices from the same agency, oldest first. */
  pastBidders?: number[];
  /** Negotiation: technical scores (out of 90 or 80) of past winners and runners-up. */
  techScores?: { winner: number; runnerUp: number }[];
  /** Qualification: past 사정률 (예정가격 ÷ 기초금액, %) at this agency, oldest first. */
  assessRates?: number[];
}

/** A file attached to a notice or a pre-spec. */
export interface Attachment {
  name: string;
  url: string;
}

/**
 * What reading one attachment came to (live notices whose attachments the
 * extraction job processed; see attachments.ts).
 * - `read`: its text was analyzed
 * - `partial`: only the start was analyzed (the file was long)
 * - `unread`: not analyzed; `reason` says why (스캔 문서, 형식, 개수 상한, 오류)
 */
export interface AttachmentRead {
  name: string;
  url?: string;
  state: "read" | "partial" | "unread";
  /** Why, in plain Korean, when the state is not `read`. */
  reason?: string;
}

/**
 * One bid notice (입찰공고). Dates are ISO 8601 timestamps (UTC or with an
 * offset); format them with the KST helpers in `format.ts`.
 */
export interface Bid {
  /** URL-safe id used in `/bids/[id]`: `bid_no-bid_ord` for live data, `b01` for demo. */
  id: string;
  source: DataOrigin;
  /** 입찰공고번호 */
  no: string;
  /** 공고차수 */
  ord: string;
  title: string;
  /** 공고기관 */
  agency: string;
  /** 수요기관, when different from the 공고기관. */
  demandAgency?: string;
  /** 지방자치단체 계약이면 true (복수예비가격 범위 ±3%) */
  localGov: boolean;
  /** 일반용역 / 기술용역 / ... as published. */
  workType: string;
  method: ContractMethod;
  /** Raw 계약체결방법명 / 낙찰방법명, for display when `method` is `other`. */
  contractMethodName?: string;
  awardMethodName?: string;
  /** 추정가격 (VAT 제외), KRW. null when the notice does not publish it. */
  estPrice: number | null;
  /** 배정예산, KRW. */
  budget?: number;
  /** 기초금액, KRW. Qualification only; may be published after the notice. */
  basePrice?: number;
  /** 낙찰하한율, %. Qualification only. */
  lowerRate?: number;
  /** Negotiation scoring split. */
  ratio?: { tech: number; price: number };
  /** 공고 게시 */
  postedAt: string;
  /** 질의 마감 */
  questionAt?: string;
  /** 입찰(제안서) 마감 */
  closeAt: string;
  /** 개찰 */
  openAt: string;
  /** 정정공고 */
  amended?: { reason: string; at: string };
  /** 긴급공고 */
  urgent?: boolean;
  /** 취소공고: the notice was withdrawn. Lists leave these out. */
  cancelled?: boolean;
  /** Link to the original notice on 나라장터. */
  noticeUrl?: string;
  attachments: Attachment[];
  /**
   * What the extraction job read of each attachment. Absent until it ran, and
   * on list rows and demo notices.
   */
  attachmentReads?: AttachmentRead[];
  keywords: string[];
  summary: string;
  scope: string[];
  requirements: Requirement[];
  requirementsStatus: RequirementsStatus;
  competition: Competition;
  /**
   * Why the collector counted the notice as SW work (bids.raw.swReasons, see
   * lib/domain/sw-basis.ts). Absent on demo notices and rows stored without it.
   */
  swReasons?: string[];
  /** Pre-spec this notice grew out of, if any. */
  prespecId?: string;
}

/** A pre-spec (사전규격): published before the notice for comments. */
export interface Prespec {
  id: string;
  source: DataOrigin;
  /** 사전규격등록번호 */
  no: string;
  title: string;
  agency: string;
  /** 배정예산 or 추정가격, KRW. null when unknown. */
  estPrice: number | null;
  postedAt: string;
  /** 의견등록 마감 */
  opinionCloseAt: string;
  /** Expected notice date, estimated from the agency's past lag. */
  expectedNoticeAt?: string;
  keywords: string[];
  highlights: string[];
  incumbent?: string;
  /** Notices this pre-spec turned into. Non-empty means 본공고로 전환됨. */
  linkedBidIds: string[];
  specUrls: Attachment[];
}

export interface LicenseHolding {
  code: string;
  name: string;
}

export interface DirectProduction {
  product: string;
  /** ISO date (YYYY-MM-DD) */
  validUntil: string;
}

/** A past contract the company performed (수행 실적). */
export interface WorkRecord {
  id: string;
  title: string;
  agency: string;
  amount: number;
  year: number;
  keywords: string[];
}

/** @deprecated Prototype name; prefer `WorkRecord` (this one shadows the global `Record`). */
export type Record = WorkRecord;

export interface Profile {
  companyName: string;
  bizNo: string;
  size: CompanySize;
  /** 시·도 from `REGIONS` (본점 소재지). */
  region: string;
  /**
   * 시·군·구 of `region` from `DISTRICTS` (본점 소재 시·군·구), "" when not
   * given. Settles 참가 가능 지역 written at 시·군·구 level.
   */
  district: string;
  licenses: LicenseHolding[];
  directProduction: DirectProduction[];
  creditGrade: string;
  records: WorkRecord[];
  interests: string[];
  excludes: string[];
  amountMin: number;
  amountMax: number;
  /** 공통 조항 the company has confirmed (회사 프로필 "공통 참가자격 확인"). */
  declarations: Declaration[];
}

export interface CheckResult {
  requirement: Requirement;
  status: CheckStatus;
  /** One sentence: why this status. */
  note: string;
  /** A document to obtain and submit (제조사 기술지원확약서 등), shown under 준비할 서류. */
  document?: boolean;
}

export interface MatchResult {
  bid: Bid;
  verdict: Verdict;
  checks: CheckResult[];
  /** 0-100, how closely the work matches what the company does. */
  fit: number;
  fitReasons: string[];
  excludedBy?: string;
  /** Pledges every bidder signs (청렴계약이행서약서, 선정방식 이의 없음 확약): to prepare, not checked. */
  paperwork: Requirement[];
  /** Items the reader marked as 평가·배점 items, not 참가자격: shown apart, not checked. */
  asides: Requirement[];
}
