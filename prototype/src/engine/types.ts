// Domain model for BidPilot.
// Field names follow the procurement concepts, not any one API, so the same
// engine can run on demo data now and on collected 나라장터 data later.

export type ContractMethod = "negotiation" | "qualification";

export type Verdict = "go" | "check" | "no";
export type CheckStatus = "pass" | "fail" | "unknown";

export type CompanySize = "micro" | "small" | "medium" | "large";

/** Where a requirement was read from. `api` = a structured OpenAPI field,
 * `attachment` = text extracted from the notice or RFP file. */
export interface ReqSource {
  kind: "api" | "attachment";
  /** e.g. "면허제한정보", "입찰공고문 제4조" */
  label: string;
  /** The original wording, quoted. */
  quote: string;
}

export type RequirementRule =
  | { type: "license"; anyOf: string[] }
  | { type: "region"; allowed: string[] | "nationwide" }
  | { type: "companySize"; allowed: CompanySize[] }
  | { type: "directProduction"; product: string }
  | { type: "record"; keywords: string[]; minAmount: number; withinYears: number }
  | { type: "credit"; minGrade: string }
  | { type: "manual"; reason: string };

export interface Requirement {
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

export interface Competition {
  incumbent?: Incumbent;
  /** Bidder counts on comparable past notices from the same agency, oldest first. */
  pastBidders: number[];
  /** Negotiation: technical scores (out of 90 or 80) of past winners and runners-up. */
  techScores?: { winner: number; runnerUp: number }[];
  /** Qualification: past 사정률 (예정가격 ÷ 기초금액, %) at this agency, oldest first. */
  assessRates?: number[];
}

export interface Bid {
  /** URL-safe id used in the hash route. */
  id: string;
  /** 입찰공고번호 */
  no: string;
  /** 공고차수 */
  ord: string;
  title: string;
  agency: string;
  /** 지방자치단체 계약이면 true (복수예비가격 범위 ±3%) */
  localGov: boolean;
  workType: "일반용역" | "기술용역";
  method: ContractMethod;
  /** 추정가격 (VAT 제외), KRW */
  estPrice: number;
  /** 기초금액, KRW. Qualification only; may be published after the notice. */
  basePrice?: number;
  /** 낙찰하한율, %. Qualification only. */
  lowerRate?: number;
  /** Negotiation scoring split. */
  ratio?: { tech: number; price: number };
  postedOffset: number;
  closeOffset: number;
  openOffset: number;
  questionOffset?: number;
  amended?: { reason: string; offset: number };
  urgent?: boolean;
  keywords: string[];
  summary: string;
  scope: string[];
  requirements: Requirement[];
  competition: Competition;
  /** Pre-spec this notice grew out of, if any. */
  prespecId?: string;
}

export interface Prespec {
  id: string;
  /** 사전규격등록번호 */
  no: string;
  title: string;
  agency: string;
  estPrice: number;
  postedOffset: number;
  opinionOffset: number;
  /** Expected notice date, estimated from the agency's past lag. */
  expectedNoticeOffset: number;
  keywords: string[];
  highlights: string[];
  incumbent?: string;
}

export interface LicenseHolding {
  code: string;
  name: string;
}

export interface DirectProduction {
  product: string;
  /** ISO date */
  validUntil: string;
}

export interface Record {
  id: string;
  title: string;
  agency: string;
  amount: number;
  year: number;
  keywords: string[];
}

export interface Profile {
  companyName: string;
  bizNo: string;
  size: CompanySize;
  region: string;
  licenses: LicenseHolding[];
  directProduction: DirectProduction[];
  creditGrade: string;
  records: Record[];
  interests: string[];
  excludes: string[];
  amountMin: number;
  amountMax: number;
}

export interface CheckResult {
  requirement: Requirement;
  status: CheckStatus;
  /** One sentence: why this status. */
  note: string;
}

export interface MatchResult {
  bid: Bid;
  verdict: Verdict;
  checks: CheckResult[];
  /** 0-100, how closely the work matches what the company does. */
  fit: number;
  fitReasons: string[];
  excludedBy?: string;
}
