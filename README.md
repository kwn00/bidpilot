# 입찰파일럿 (BidPilot)

SW 유지관리 중소기업이 나라장터 공고마다 **참여할지 말지(Go/No-go)** 를 빠르게 판단하도록 돕는 도구입니다.

- 공고의 참가자격(업종, 지역, 기업 규모, 직접생산확인, 실적, 신용등급)을 회사 프로필과 하나씩 대조해 **참여가능 / 확인필요 / 참여불가**로 판정합니다. 판정마다 공고 원문을 인용해 근거로 보여 줍니다.
- 협상에 의한 계약은 **가격점수 시뮬레이터**와 과거 기술점수 분포를, 적격심사는 **낙찰하한가 구간 계산기**(복수예비가격 추첨 모형)를 제공합니다.
- 대표 결재용 **입찰 참여 품의서**와 제안서 목차 초안을 만듭니다.

Next.js(App Router) 앱을 Vercel에 배포하고, Supabase(Postgres + Auth)에 공공데이터포털 나라장터 OpenAPI 공고를 정기 수집합니다. 첨부 문서의 참가자격은 Claude API로 공고마다 한 번 구조화합니다.

> 환경 변수가 없거나 Supabase에 공고가 아직 없으면 **가상의 데모 데이터**로 동작합니다. 데모 화면의 공고, 기관, 업체는 모두 가상입니다.

## 실행

Node.js 22가 필요합니다.

```bash
npm install
```

```bash
npm run dev
```

| 명령 | 내용 |
| --- | --- |
| `npm run dev` | 개발 서버 |
| `npm run build` / `npm start` | 프로덕션 빌드와 실행 |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest 단위 테스트(판정 엔진, 가격 계산, 날짜, 매퍼) |
| `npm run collect:once` | 수집 작업을 한 번 실행(`scripts/collect-once.ts`) |

## 환경 변수

값은 Vercel 프로젝트 설정에만 두고 저장소에는 넣지 않습니다. 하나도 없어도 앱은 빌드되고 데모 모드로 실행됩니다.

| 이름 | 범위 | 용도 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 공개 | Supabase 프로젝트 주소 |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 공개 | Supabase publishable 키(RLS 적용) |
| `SUPABASE_SECRET_KEY` | 서버 전용 | 수집·추출 작업의 쓰기(RLS 우회) |
| `DATA_GO_KR_SERVICE_KEY` | 서버 전용 | 공공데이터포털 서비스키(Decoding 키) |
| `ANTHROPIC_API_KEY` | 서버 전용 | 첨부 문서 자격요건 추출, 초안 다듬기 |

데이터베이스 스키마는 `supabase/migrations/`에 있습니다.

## 구조

| 경로 | 내용 |
| --- | --- |
| `app/` | 페이지(오늘 공고, 공고 상세, 사전규격, 관심 공고, 회사 프로필), 로그인, 작업용 API 라우트 |
| `components/` | 화면 컴포넌트(카드, 차트, 가격 도구, 품의서, 초안 패널) |
| `lib/domain/` | 판정 엔진(`match.ts`), 가격 계산(`pricing.ts`), 포맷과 한국 시간 날짜(`format.ts`), 도메인 타입. 입출력 없는 순수 코드 |
| `lib/demo/` | 가상 데모 공고·사전규격·회사 프로필. 날짜는 오늘 기준 영업일로 계산 |
| `lib/data/` | 화면이 읽는 `DataSource` 인터페이스, 데모/Supabase 구현 선택(`getDataSource`), 서버 액션 |
| `lib/db/` | DB 행 타입과 행 ↔ 도메인 변환(jsonb 검증 포함) |
| `lib/supabase/` | Supabase 클라이언트(서버, 브라우저, 관리자) |
| `lib/g2b/` | 나라장터 OpenAPI 클라이언트와 수집기 |
| `lib/extract/` | 첨부 문서(PDF, HWPX, HWP) 읽기와 자격요건 추출 |
| `supabase/migrations/` | Postgres 스키마와 행 수준 보안 정책 |
| `prototype/` | 이전 Vite 프로토타입(claude.ai 아티팩트). 디자인과 문구의 기준 |

## 프로토타입 아티팩트 빌드

`prototype/`은 독립된 패키지입니다. JS와 CSS가 모두 인라인된 `prototype/dist-artifact/bidpilot.html`을 만듭니다.

```bash
cd prototype && npm install && npm run artifact
```

## 원칙

- 판정은 결정론 규칙으로 계산하고, 프로필에 없는 사실은 추측하지 않고 **확인필요**로 둡니다. 첨부 문서를 아직 읽지 못한 공고는 참여가능으로 판정하지 않습니다.
- 숫자(가격점수, 하한가 구간, 확률)는 코드로 계산합니다. Claude는 자격요건 구조화와 문장 다듬기만 합니다.
- 판정은 참고 자료이며 법률 자문을 대신하지 않습니다. 화면마다 원문 확인을 안내합니다.
