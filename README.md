# 입찰파일럿 (BidPilot)

SW 유지관리 중소기업이 나라장터 공고마다 **참여할지 말지(Go/No-go)** 를 빠르게 판단하도록 돕는 도구입니다.

- 공고의 참가자격(업종, 지역, 기업 규모, 직접생산확인, 실적, 신용등급)을 회사 프로필과 하나씩 대조해 **참여가능 / 확인필요 / 참여불가**로 판정합니다. 판정마다 공고 원문을 인용해 근거로 보여 줍니다.
- 협상에 의한 계약은 공고의 기술·가격 배점으로 계산하는 **가격점수 시뮬레이터**를(배점이 없는 공고는 90 : 10으로 가정), 적격심사는 낙찰하한가 기준 **투찰 구간 계산기**(복수예비가격 추첨 모형)를 제공합니다. 기초금액은 수집할 때마다 마감 전 적격심사 공고의 것을 나라장터에서 받아 오고, 아직 공개 전이면 추정가격 × 1.1로 가정하며, 공고에 낙찰하한율이 없으면 89.995%로 가정합니다. 개찰 결과를 아직 수집하지 않아 과거 기술점수·사정률 분포와 현 수행사는 실데이터에서 제공하지 않습니다.
- 대표 결재용 **입찰 참여 품의서**와 제안서 목차 초안을 만듭니다. 품의서에는 가격 도구에서 정한 투찰금액(적격심사)이나 투찰률(협상)을 "투찰 기준(안)"으로, 질의·입찰 마감·개찰 일정과 마감에서 영업일로 거꾸로 센 내부 준비 일정(결재, 전자입찰서 제출)을 넣습니다. 숫자와 날짜는 모두 코드로 계산합니다.

Next.js(App Router) 앱을 Vercel에 배포하고, Supabase(Postgres + Auth)에 공공데이터포털 나라장터 OpenAPI 공고를 정기 수집합니다. 첨부 문서의 참가자격은 Claude API로 공고마다 한 번 구조화합니다.

> 환경 변수가 없거나 Supabase에 공고가 아직 없으면 **가상의 데모 데이터**로 동작합니다. 데모 화면의 공고, 기관, 업체는 모두 가상입니다.

**실데이터로 전환하려면 [`docs/SETUP.md`](docs/SETUP.md)의 순서를 따르세요.** 데이터베이스 마이그레이션, 로그인 주소, 첫 수집 실행, 결과 확인, 첫 실행 후 확인할 API 정보가 있습니다.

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
| `npm test` | Vitest 단위 테스트(판정 엔진, 수집기, 첨부 추출, 로그인·저장, 화면) |
| `npm run collect:once` | 수집 작업을 내 PC에서 한 번 실행(`scripts/collect-once.ts`, `--dry-run`, `--hours N`). 키는 `.env.local`에서 읽음(`.env.example` 참고) |

## 환경 변수

값은 Vercel 프로젝트 설정에만 두고 저장소에는 넣지 않습니다. 하나도 없어도 앱은 빌드되고 데모 모드로 실행됩니다. 개발과 테스트에도 키 값은 필요 없습니다.

| 이름 | 범위 | 용도 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 공개 | Supabase 프로젝트 주소 |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 공개 | Supabase publishable 키(RLS 적용) |
| `SUPABASE_SECRET_KEY` | 서버 전용 | 수집·추출 작업의 쓰기(RLS 우회), Claude 사용 횟수 집계, 로그인 요청에 방문자 IP 전달(`sb_secret_…` 키일 때) |
| `DATA_GO_KR_SERVICE_KEY` | 서버 전용 | 공공데이터포털 서비스키(Decoding 키) |
| `ANTHROPIC_API_KEY` | 서버 전용 | 첨부 문서 자격요건 추출, 초안 다듬기 |
| `CRON_SECRET` | 서버 전용 | 정기 작업 주소 잠금. Vercel이 일정 호출마다 `Authorization: Bearer` 헤더로 보내고, 없으면 작업 주소는 503으로 답하고 아무것도 실행하지 않음 |

선택 변수 `BIDPILOT_ALERT_WEBHOOK_URL`(Discord 실패 알림), `BIDPILOT_AI_DAILY_LIMIT`, `BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT`, `BIDPILOT_AI_GLOBAL_DAILY_LIMIT`, `BIDPILOT_SIGNUPS`, `BIDPILOT_WRITE_MODEL`, `BIDPILOT_EXTRACT_MODEL`, `BIDPILOT_ATTACHMENT_HOSTS`는 [`docs/SETUP.md`](docs/SETUP.md) 3장에 있습니다.

데이터베이스 스키마는 `supabase/migrations/`에 있고, 번호 순서대로 적용합니다.

## 정기 작업

`vercel.json`의 `schedules`에 경로(path) 대상으로 정의되어 있고, 프로덕션 배포에서만 자동으로 실행됩니다(한국 시간). 작업 주소는 공개 주소라 `CRON_SECRET`으로 잠그고, 일정 이름 확인과 실행 단위 중복 방지(`job_claims`)를 거칩니다(`lib/jobs/schedule.ts`).

| 일정 | 시각 | 라우트 | 내용 |
| --- | --- | --- | --- |
| `g2b-collect` | 07:10, 12:10, 17:10, 21:10 | `app/api/jobs/collect` | 최근 48시간의 용역 입찰공고(등록·변경)와 사전규격을 모아 SW 공고만 저장 |
| `g2b-extract` | 07:00~22:30, 30분마다 | `app/api/jobs/extract` | 마감이 가까운 공고부터 첨부(PDF, HWPX, HWP, DOCX, ZIP 안 문서)를 읽어 참가자격을 Claude로 구조화(실행당 최대 40건) |

실행 기록은 Supabase `collection_runs` 테이블과 Vercel 대시보드의 Schedules에서 봅니다.

## 구조

| 경로 | 내용 |
| --- | --- |
| `app/` | 페이지(오늘 공고, 공고 상세, 사전규격, 관심 공고, 회사 프로필), 로그인(`login/`, `auth/`), 정기 작업(`api/jobs/`)과 Claude 초안(`api/ai/`) 라우트 |
| `proxy.ts` | 요청마다 새 nonce로 콘텐츠 보안 정책(CSP)을 붙이고 로그인 세션 갱신(Next.js 16 proxy). 리디렉션은 하지 않음 |
| `components/` | 화면 컴포넌트(앱 셸, 카드, 차트, 가격 도구, 품의서, 초안 패널, 작업 공간 상태) |
| `lib/domain/` | 판정 엔진(`match.ts`), 가격 계산(`pricing.ts`), 사전규격 검색·회사 대조(`prespec.ts`), 확인필요 항목 중 준비할 서류·평가 항목 구분(`paperwork.ts`), SW 분류 근거(`sw-basis.ts`), 포맷과 한국 시간 날짜(`format.ts`), 도메인 타입. 입출력 없는 순수 코드 |
| `lib/demo/` | 가상 데모 공고·사전규격·회사 프로필. 날짜는 오늘 기준 영업일로 계산 |
| `lib/data/` | 화면이 읽는 `DataSource` 인터페이스, 데모/Supabase 구현 선택(`getDataSource`), 서버 액션(프로필 저장, 관심 공고) |
| `lib/db/` | DB 행 타입과 행 ↔ 도메인 변환(jsonb 검증 포함) |
| `lib/supabase/` | Supabase 클라이언트(서버, 브라우저, 관리자) |
| `lib/g2b/` | 나라장터 OpenAPI 클라이언트와 수집기. API 주소와 필드 이름은 모두 `spec.ts`에 있음 |
| `lib/extract/` | 첨부 문서(PDF, HWPX, HWP, DOCX, ZIP 안 문서) 내려받기·읽기와 자격요건 추출 |
| `lib/ai/` | Claude 초안·품의서 라우트의 공통 처리, 프롬프트, 사용자별 하루 한도 |
| `lib/security/` | 콘텐츠 보안 정책(`csp.ts`): 어떤 출처를 왜 허용하는지 주석에 있음 |
| `lib/jobs/` | 정기 작업 라우트 공통 래퍼(`CRON_SECRET` 확인, 일정 이름 확인, 중복 실행 방지, `handleSchedule`) |
| `supabase/migrations/` | Postgres 스키마와 행 수준 보안 정책 |
| `.github/workflows/ci.yml` | 풀 리퀘스트와 `main` 푸시마다 typecheck·테스트·빌드, `npm audit`(high 이상) |
| `docs/` | 실데이터 전환 설정(`SETUP.md`), 로그인 설정(`AUTH.md`), 아키텍처(`ARCHITECTURE.md`) |
| `prototype/` | 이전 Vite 프로토타입(claude.ai 아티팩트). 디자인과 문구의 기준 |

## 보안

- **응답 헤더**: 모든 응답에 `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`(`next.config.ts`). HSTS는 Vercel이 붙입니다.
- **콘텐츠 보안 정책(CSP)**: 페이지마다 `proxy.ts`가 새 nonce를 만들어 붙입니다(`lib/security/csp.ts`). 스크립트는 이 사이트에서 온 것과 nonce가 맞는 것만 실행되고, 다른 사이트의 프레임·폼 전송·`<object>`는 막습니다. 브라우저는 이 앱(`/api/ai/*`, 서버 액션, `/_vercel/*` 분석)만 호출하고 Supabase와 Claude API는 서버에서만 부릅니다. 웹 폰트(Google Fonts), 개발 서버, 미리보기 배포의 Vercel 툴바는 따로 허용합니다. 외부 스크립트나 출처를 새로 쓰면 `csp.ts`에 추가하고 테스트를 고칩니다.
- **CI**: 풀 리퀘스트마다 GitHub Actions가 typecheck·테스트·빌드와 `npm audit --audit-level=high`를 돌립니다. 비밀값이 필요 없습니다(데모 모드로 빌드).
- **의존성**: `@vercel/schedules` → `@vercel/oidc` → `@vercel/cli-config`가 취약한 `zod` 4.1.11을 고정해서, `package.json`의 `overrides`로 4.6.6 이상을 씁니다. `@vercel/oidc`가 고쳐진 버전을 내면 지웁니다.
- 저장소가 공개입니다. 키·실제 고객이나 회사 정보·내부 메모는 커밋, PR, 이슈에 넣지 않습니다.

## 프로토타입 아티팩트 빌드

`prototype/`은 독립된 패키지입니다. JS와 CSS가 모두 인라인된 `prototype/dist-artifact/bidpilot.html`을 만듭니다.

```bash
cd prototype && npm install && npm run artifact
```

## 원칙

- 판정은 결정론 규칙으로 계산하고, 프로필에 없는 사실은 추측하지 않고 **확인필요**로 둡니다. 첨부 문서를 아직 읽지 못한 공고는 참여가능으로 판정하지 않습니다.
- 거의 모든 공고에 들어가는 공통 조항(입찰참가자격 등록, 부정당업자·조세포탈 등 결격 사유, 대기업·상호출자제한기업집단 제한)은 회사 프로필의 **공통 참가자격 확인**에서 한 번 체크하면 모든 공고에 적용됩니다. 대기업 제한은 중소기업 프로필일 때만 체크로 충족되고, 발주기관과의 관계에 따라 달라지는 수의계약 제한은 공고마다 확인합니다. 프로필을 저장하기 전에는 세 항목을 모두 확인한 데모 회사로 판정하지만, 이 확인은 실제 회사 프로필로 넘어가지 않습니다.
- 숫자(가격점수, 하한가 구간, 확률)는 코드로 계산합니다. Claude는 자격요건 구조화와 문장 다듬기만 합니다.
- 판정은 참고 자료이며 법률 자문을 대신하지 않습니다. 화면마다 원문 확인을 안내합니다.
