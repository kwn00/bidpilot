# 실데이터 전환 설정 (소유자용)

코드는 `main` 브랜치에 있고, `main`이 Vercel 프로덕션 브랜치입니다. Vercel에는 환경 변수 다섯 개(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATA_GO_KR_SERVICE_KEY`, `ANTHROPIC_API_KEY`)가 들어가 있어야 합니다. 아래 순서대로 하면 가상 데모 화면이 나라장터 실데이터로 바뀝니다.

- 키 값은 Vercel과 Supabase 대시보드에만 둡니다. 저장소, 대화, 이슈, 스크린숏에 붙여 넣지 마세요. 개발과 테스트에는 키 값이 필요 없습니다. 코드는 실행할 때 환경 변수를 읽기만 하고, 값이 없으면 데모 데이터로 동작합니다.
- 각 단계 끝의 **확인**을 보고 다음 단계로 넘어가세요.
- 순서가 중요합니다. 데이터베이스(1장)와 `CRON_SECRET`(3장)을 먼저 준비하고, 마지막에 프로덕션 배포를 확인합니다(4장).

## 1. 데이터베이스 만들기 (SQL Editor)

Supabase 대시보드 → 프로젝트 → **SQL Editor** → **New query**에서 아래 파일을 **번호 순서대로 하나씩** 실행합니다. 파일 내용을 전부 복사해 붙여 넣고 **Run**을 누릅니다.

| 순서 | 파일 | 내용 |
| --- | --- | --- |
| 1 | `supabase/migrations/0001_init.sql` | 테이블(`bids`, `prespecs`, `collection_runs`, `profiles`, `watchlist`)과 행 수준 보안 |
| 2 | `supabase/migrations/0002_auth_access.sql` | 테이블 권한 재설정, 프로필 크기 상한, 색인, `last_collected_at()` 함수 |
| 3 | `supabase/migrations/0003_ai_usage.sql` | Claude 초안 사용 횟수 테이블 `ai_usage`와 `consume_ai_call()` 함수 |
| 4 | `supabase/migrations/0004_feed_jobs_limits.sql` | 공고번호별 최신 차수 뷰 `bids_current`, 정기 작업 중복 실행 방지 테이블 `job_claims`, 서비스 전체 Claude 하루 한도, 오래된 원본 응답 정리 함수, 색인 |
| 5 | `supabase/migrations/0005_bid_ratios_and_method.sql` | 데이터 보정(스키마 변경 없음): 이미 수집한 공고의 기술·가격 배점을 저장된 원본 응답에서 채우고, 낙찰방법에 "적격심사"가 없는 공고(예: "규격가격동시입찰-제안적격자 중 예가 내 최저가 투찰자")를 적격심사에서 기타로 옮김 |

- `0001`은 **한 번만** 실행합니다. 두 번 실행하면 `relation "bids" already exists` 오류가 납니다. 이 오류가 나면 이미 적용된 것이니 다음 파일로 넘어가세요.
- `0002`, `0003`, `0004`, `0005`는 여러 번 실행해도 안전합니다.
- `0004`를 빠뜨려도 앱은 동작하지만(로그에 한 번 경고), 정정·취소 공고 처리, 중복 실행 방지, 서비스 전체 한도가 빠집니다. 꼭 적용하세요.
- `0005`는 이 수정 전에 수집한 공고만 고칩니다(이후 수집분은 수집기가 바로 저장). 빠뜨리면 그 공고들은 배점이 비어 90 : 10 가정으로 보이고, 일부는 적격심사 계산기가 잘못 나옵니다. 처음 설치할 때는 공고가 없으니 실행해도 바뀌는 행이 없습니다.
- 실행 후 Supabase 데이터베이스 린터(Advisors)가 `last_collected_at`을 "anon이 실행할 수 있는 SECURITY DEFINER 함수"로 표시할 수 있습니다. 의도한 설정입니다. 이 함수는 입력을 받지 않고 마지막 수집 시각 하나만 돌려줍니다.

**확인:** 왼쪽 **Table Editor**에 `bids`, `prespecs`, `collection_runs`, `profiles`, `watchlist`, `ai_usage`, `job_claims` 일곱 테이블과 뷰 `bids_current`가 보입니다.

## 2. 로그인 주소 설정 (Supabase Auth)

Supabase 대시보드 → **Authentication → URL Configuration**에서 설정합니다. 자세한 설명과 이메일 발송 설정은 [`docs/AUTH.md`](AUTH.md)에 있습니다.

| 항목 | 값 |
| --- | --- |
| Site URL | `https://<운영 도메인>` |
| Redirect URLs | `https://<운영 도메인>/auth/callback**` |
| | `https://<프로젝트>-*-<팀 슬러그>.vercel.app/auth/callback**` (미리보기 배포에서도 로그인하려면) |
| | `http://localhost:3000/auth/callback**` (로컬 개발을 할 때만) |

- 끝의 `**`를 빼면 안 됩니다. 초대 메일 등의 링크는 `/auth/callback?next=...`로 돌아오는데, Supabase는 쿼리 문자열까지 비교합니다. (로그인 자체는 메일의 6자리 코드로 합니다.)
- **메일 템플릿을 바꿔야 6자리 코드 로그인이 됩니다.** [`docs/AUTH.md`](AUTH.md) 4장의 템플릿을 **Magic Link**와 **Confirm signup**에 넣으세요. 바꾸지 않으면 메일에 코드가 없고, 링크는 요청한 브라우저에서만 열립니다.
- 파일럿 고객을 초대하기 전에 [`docs/AUTH.md`](AUTH.md) 2장(자체 SMTP와 발송 한도)과 3장(초대한 사람만 가입)을 마치세요. Supabase 기본 메일은 시간당 몇 통만 보내고, 팀 구성원 주소로만 보냅니다.

**확인:** 4장의 배포가 끝난 뒤 운영 주소의 `/login`에서 본인 이메일로 로그인 코드를 받아 입력하면, 왼쪽 메뉴 아래(휴대폰에서는 회사 프로필 화면)에 이메일 주소가 표시됩니다.

## 3. 환경 변수: `CRON_SECRET` 추가 (필수)

수집·추출 작업은 Vercel Schedules가 정해진 시각에 `/api/jobs/collect`, `/api/jobs/extract` 주소를 호출해 실행합니다. 이 주소는 공개되어 있어서, Vercel만 아는 비밀값 `CRON_SECRET`으로 잠급니다. Vercel은 이 변수가 있으면 정기 호출마다 `Authorization: Bearer <값>` 헤더를 붙이고, 앱은 값이 맞을 때만 작업을 실행합니다.

1. 32자 이상의 무작위 문자열을 만듭니다. 비밀번호 관리자의 생성기를 쓰거나, Mac 터미널에서 `openssl rand -base64 32`를 실행합니다. 이 값은 어디에도 붙여 넣지 말고 바로 다음 단계에만 씁니다.
2. Vercel → 프로젝트 → **Settings → Environment Variables → Add**에서 이름 `CRON_SECRET`, 값은 방금 만든 문자열, 유형은 **Secret**, 환경은 **Production**(미리보기에서도 일정을 켤 생각이면 Preview도)을 고르고 저장합니다.

- 이 변수가 없으면 두 작업 주소는 모두 503으로 답하고 **아무것도 실행하지 않습니다**. 값이 틀린 요청은 401입니다.
- 나중에 값을 바꾸면 새 배포(Redeploy)부터 적용됩니다.

기존 다섯 변수도 확인하세요. **Production과 Preview** 둘 다에 들어가 있어야 합니다. 서버 전용 세 개(`SUPABASE_SECRET_KEY`, `DATA_GO_KR_SERVICE_KEY`, `ANTHROPIC_API_KEY`)는 **Secret** 유형이어야 합니다. Secret은 저장 후 다시 볼 수 없고, `vercel env pull`로도 내려받을 수 없습니다. `NEXT_PUBLIC_`으로 시작하는 두 개는 브라우저에 공개되는 값이라 Config 유형입니다.

필요할 때만 넣는 선택 변수입니다. 비밀값이 아니므로 Config 유형으로 넣습니다.

| 이름 | 기본값 | 용도 |
| --- | --- | --- |
| `BIDPILOT_AI_DAILY_LIMIT` | `20` | 로그인 사용자 한 명이 하루(한국 시간)에 Claude 초안·품의서 다듬기를 부를 수 있는 횟수(1~1000) |
| `BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT` | `5` | 가입한 지 7일이 안 된 계정의 하루 호출 횟수(1~1000, `BIDPILOT_AI_DAILY_LIMIT`보다 크면 그 값). 새로 만든 계정 몇 개가 서비스 전체 한도를 다 써 버리지 못하게 합니다 |
| `BIDPILOT_AI_GLOBAL_DAILY_LIMIT` | `200` | 모든 사용자를 합친 하루(한국 시간) Claude 초안·품의서 호출 상한(1~100000). 넘으면 "오늘 서비스 전체 사용 한도에 도달했어요"가 표시됩니다. 가입이 열려 있으면 다른 사람의 계정도 이 한도를 함께 쓰므로, 운영에서는 `BIDPILOT_SIGNUPS=closed`를 권합니다 |
| `BIDPILOT_SIGNUPS` | `open` | `closed`로 두면 이미 계정이 있는 주소(Supabase에서 초대한 주소)만 로그인 코드를 받습니다. 다른 값도 `closed`로 취급합니다. [`docs/AUTH.md`](AUTH.md) 3장 |
| `BIDPILOT_ALERT_WEBHOOK_URL` | (없음) | **Secret 유형, Production만.** Discord 채널 웹후크 주소. 정기 작업이 실패하면 이 채널로 한 줄 알림이 옵니다(같은 실패는 6시간에 한 번). 새로 배포한 뒤 첫 정기 작업이 돌면 "연결됐다"는 확인 메시지가 한 번 옵니다. 만드는 법: Discord 서버 설정 → 연동(Integrations) → 웹후크 → 새 웹후크 → 알림 받을 채널 선택 → 웹후크 URL 복사 |
| `BIDPILOT_WRITE_MODEL` | `claude-sonnet-5-5` | 초안·품의서 문장 모델 |
| `BIDPILOT_EXTRACT_MODEL` | `claude-haiku-5-5` | 첨부 문서 자격요건 추출 모델 |
| `BIDPILOT_ATTACHMENT_HOSTS` | (없음) | 첨부 다운로드를 허용할 호스트 추가. 쉼표로 구분. `g2b.go.kr`, `pps.go.kr`와 그 하위 도메인은 기본 허용 |

- 변수를 추가하거나 바꾼 뒤에는 **Deployments → 최신 프로덕션 배포 → Redeploy**를 해야 반영됩니다. `NEXT_PUBLIC_` 변수는 빌드할 때 화면 코드에 들어가므로 특히 그렇습니다.

**확인:** Environment Variables 목록에 `CRON_SECRET`이 Secret으로 보입니다.

## 4. 프로덕션 배포

정기 수집은 **프로덕션 배포에서만 자동으로 켜집니다**. 미리보기(Preview) 배포에서는 꺼진 채로 등록되므로, 같은 Supabase에 미리보기와 운영이 동시에 쓰는 일은 없습니다.

1. 변경은 작업 브랜치에서 PR로 올리고, GitHub에서 `main`에 병합합니다. `main`에 병합되면 Vercel이 프로덕션 배포를 시작합니다.
2. Vercel 대시보드 → 프로젝트 → **Deployments**에서 새 프로덕션 배포가 **Ready**가 될 때까지 기다립니다.
3. **Schedules** 화면에 `g2b-collect`, `g2b-extract` 두 일정이 보이는지 확인합니다.

- 이 프로젝트는 처음에 Vite 프로젝트로 만들어졌습니다. `vercel.json`의 `"framework": "nextjs"`가 이를 덮어쓰므로 대시보드의 Framework Preset은 바꾸지 않아도 됩니다.

**확인:** 운영 주소를 열면 오늘 공고 화면의 "브리핑" 옆에 "가상 데이터" 표시가 있습니다. 아직 공고를 수집하지 않았으니 정상입니다. 공고가 수집되면 "실데이터"로 바뀝니다. 로그인한 계정, 회사 프로필, 관심 공고는 이 단계에서도 실제 계정으로 저장됩니다.

## 5. 첫 수집 실행

정기 일정은 한국 시간 기준입니다. Hobby 플랜에서는 일정 시각부터 최대 15분, Pro 플랜에서는 최대 1분 늦게 시작합니다.

| 일정 이름 | 시각(한국 시간) | 작업 |
| --- | --- | --- |
| `g2b-collect` | 매일 07:10, 12:10, 17:10, 21:10 | 최근 48시간의 용역 입찰공고(등록·변경)와 사전규격 수집, SW 공고만 저장 |
| `g2b-extract` | 매일 07:00~22:30, 30분마다 | 마감이 가까운 공고부터 첨부 문서를 읽어 참가자격 추출. 한 번에 최대 40건, 약 3분 안에서 처리하고 남은 공고는 다음 실행으로 넘김 |

다음 일정을 기다리지 않고 바로 실행하려면:

1. Vercel 대시보드 → 프로젝트 → **Schedules** → `g2b-collect` → **Run Schedule**. Vercel CLI를 쓴다면 `vercel schedules invoke g2b-collect`도 같습니다.
2. 실행 기록(Executions)이 **성공**으로 바뀌면(보통 1~4분), 같은 방법으로 `g2b-extract`를 실행합니다.

- 작업 주소를 `curl`로 직접 부르면 401(비밀값 없음)이나 400(일정 호출 형식이 아님)으로 거절됩니다. 수동 실행은 대시보드나 CLI로만 합니다.
- 이런 경우에는 실행을 건너뜁니다. Vercel 기록에는 성공으로 남고, 로그에 `skipped` 한 줄이 남습니다.
  - 같은 일정 실행이 두 번 전달된 경우(`job_claims`).
  - 같은 작업이 이미 실행 중인 경우. 0004를 적용하면 작업과 단계마다 실행 중인 행이 하나만 허용됩니다.
  - 예정 시각보다 20분 넘게 늦게 도착한 실행. Vercel 장애 뒤에 밀린 실행이 한꺼번에 오는 경우입니다.
- 대시보드의 **Run Schedule**과 `vercel schedules invoke`는 호출한 시각으로 실행된다고 보고 그대로 실행합니다. 만약 수동 실행이 로그에 `skipped`로 남으면 아래의 `npm run collect:once`를 쓰세요.
- 평일 낮 시간대를 포함한 수집에서 새 공고가 0건이면 실행이 **실패**로 표시됩니다(아래 6장의 `warning`). API 조건이 틀렸다는 신호일 수 있어 일부러 눈에 띄게 했습니다.

### (선택) 지난 2주치 한 번에 채우기

정기 수집은 최근 48시간만 봅니다. 그래서 첫날에는 이틀 안에 올라온 공고만 보입니다. 이미 며칠 전에 올라와 아직 마감 전인 공고까지 바로 보려면, 본인 PC에서 한 번만 아래처럼 실행합니다(Node.js 22 필요). 이 방법은 `CRON_SECRET`이 필요 없습니다.

1. 저장소 폴더에서 `.env.example`을 `.env.local`로 복사하고, `DATA_GO_KR_SERVICE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` 세 값을 직접 입력합니다. Secret 유형이라 `vercel env pull`로는 받을 수 없습니다. `.env.local`은 저장소에 올라가지 않습니다(`.gitignore`).
2. 먼저 저장 없이 시험합니다. 공공데이터포털 키만 씁니다.

   ```bash
   npm install
   ```

   ```bash
   npm run collect:once -- --dry-run --hours 336
   ```

3. 결과가 정상이면 실제로 저장합니다.

   ```bash
   npm run collect:once -- --hours 336
   ```

4. 끝나면 `.env.local`을 지웁니다.

`--hours 336`은 14일입니다. 공공데이터포털 조회기간 제한(7일)에 맞게 자동으로 나눠 조회합니다. 출력과 로그에 키 값은 나오지 않습니다. 0004를 적용한 뒤에는 정기 수집이 공고 단계를 처리하는 동안 이 명령도 건너뜁니다(종료 코드 0, `skipped`). 몇 분 뒤 다시 실행하세요.

## 6. 결과 확인

**Supabase → Table Editor**

- `collection_runs`: 수집 한 번에 행이 네 개 생깁니다(`track`이 `bids-registered`, `bids-changed`, `prespecs-registered`, `prespecs-changed`). 추출 작업은 `job`이 `extract`인 행 하나입니다.
  - `status`: `ok`는 성공, `error`는 실패, `warning`은 끝났지만 결과가 이상함(예: 평일인데 등록 공고 0건)입니다. `warning`과 `error`인 실행은 Vercel 실행 기록에도 실패로 표시됩니다.
  - `running`으로 10분 넘게 남은 행은 다음 실행이 `error`("시간 초과로 중단됨")로 바꿉니다.
  - `fetched / kept / upserted`: API에서 받은 건수 / SW 공고로 남긴 건수 / 저장한 건수.
  - `error` 칸에는 실패 사유가 들어갑니다. `ok`인데 `경고:`로 시작하는 내용이 있으면, 일부 보조 조회(면허제한, 참가지역, 첨부)가 대체 방식으로 처리되었거나 시간 예산 때문에 건너뛴 것입니다.
- `bids`: 수집된 공고. `requirements_status`가 `api_only`(API 정보만 반영)에서 추출 후 `extracted`(첨부 분석 완료), `failed`, `unsupported`(읽을 수 없는 형식)로 바뀝니다.
  - 추출에 실패한 공고는 1시간, 4시간, 12시간 간격으로 다시 시도하고, 마감 2시간 전에 대기열에서 빠지기 30분 전까지는 꼭 한 번 더 시도합니다. 다음 시도 시각은 `extraction_meta.next_retry_at`에 있습니다.
  - 일시적인 오류(첨부 서버의 5xx·429·시간 초과·연결 오류, 파일 대신 받은 오류 페이지, Claude의 시간 초과·5xx·429)는 `extraction_meta.transient`로 따로 셉니다. 처음 3번은 시도 횟수(`attempts`)에 넣지 않습니다. 실제 실패가 3번이면 재시도를 멈춥니다(`gave_up`). 마지막 실패 사유는 `last_error`에 있습니다.
  - 다시 시도를 기다리는 동안 상태는 `failed`이고, 화면에는 "첨부 직접 확인"으로 보입니다. 공고가 정정되거나 첨부가 늘면 처음부터 다시 시도합니다.
  - 네트워크 수준의 일시 오류가 3건 연속으로 나면 그 추출 실행은 새 공고를 시작하지 않고 끝납니다. 다음 실행(30분 뒤)이 이어서 처리합니다.
  - 추출 프롬프트 버전(`lib/extract/prompt.ts`의 `EXTRACTION_VERSION`, `extraction_meta.v`)이 바뀌면, 새 공고를 먼저 처리하고 남는 자리에 예전 버전으로 추출한 공고를 마감이 가까운 순서로 다시 추출합니다. 로그 줄에 `re-extract N queued`로 나옵니다. 다시 추출하지 못한 공고는 예전 결과를 그대로 두고 `extraction_meta.upgrade_error`에 사유를 남깁니다. 일시 오류(시간 초과, 5xx, 429)는 1시간, 4시간 뒤에 다시 시도하고 세 번째에도 실패하면 그만둡니다.
  - 화면의 공고 목록에는 `is_sw`가 참인 공고만 나옵니다. 나중에 SW가 아닌 것으로 확인된 공고도 상세 화면과 관심 공고에서는 열립니다.
- `prespecs`: 수집된 SW 사전규격.
- 마감 후 90일이 지난 공고와 사전규격의 원본 응답(`raw`)은 하루 한 번 비웁니다. 데이터베이스 용량을 아끼기 위해서이며, 화면에는 영향이 없습니다.

SQL Editor에서 한 번에 보려면:

```sql
select job, track, status, fetched, kept, upserted, error, started_at, finished_at
from public.collection_runs order by id desc limit 20;

select requirements_status, count(*) from public.bids group by 1;
```

**Vercel → Schedules → 일정 → Executions**, 또는 **Logs**(함수 로그)에서 `[collect]`, `[extract]`로 시작하는 한 줄 요약을 볼 수 있습니다. 예: `[collect] ok in 42s — bids-registered ok 812/37/37; ...`. 같은 줄의 `requests.byOperation`은 API별 호출 수입니다. 공공데이터포털 하루 호출 한도를 가늠할 때 씁니다.

**운영 화면**

- 마감 전 SW 공고가 한 건 이상 저장되면 오늘 공고 화면의 표시가 "실데이터 · 마지막 수집 …"으로 바뀌고, 아래쪽에 출처 "조달청 나라장터(공공데이터포털)"가 나옵니다.
- 목록은 아직 마감되지 않은 공고를 마감이 가까운 순서로 최대 2,500건(코드의 `LIST_LIMIT`) 불러옵니다. Supabase **Settings → API**의 "Max rows"(기본 1,000)는 한 번에 받는 행 수만 제한하므로, 목록은 1,000건씩 나눠 읽어 Max rows를 바꾸지 않아도 됩니다. 2,500건보다 많으면 화면에 "마감이 먼 공고 일부는 빠졌다"는 안내가 나옵니다.
- 회사 프로필의 **공통 참가자격 확인**(입찰참가자격 등록, 입찰 참가 제한 사유 없음, 대기업·중견기업·상호출자제한기업집단 아님)은 계정마다 한 번 체크해야 합니다. 방문자와 프로필을 저장하지 않은 계정은 데모 회사로 판정하며, 데모 회사는 세 항목을 모두 확인한 것으로 봅니다(오늘 공고 브리핑에 "데모 회사 기준입니다"가 표시됨). 회사 프로필 양식은 이 체크를 넘겨주지 않고 비운 채 시작하므로, 새 계정은 해당하는 항목을 직접 체크해야 합니다. 체크하지 않으면 이 조항이 있는 공고는 모두 확인필요로 남습니다. 대기업 제한 조항은 기업 규모가 소상공인·소기업·중기업일 때만 체크로 충족되고, 중견·대기업이면 공고마다 확인필요입니다. 발주기관에 따라 달라지는 제한(이해충돌방지법 수의계약 제한, 수의계약 배제사유)은 체크와 상관없이 확인필요로 남습니다.
- 계속 "가상 데이터"라면 `bids`에 마감 전 공고가 없거나, Supabase 환경 변수가 이 배포에 들어가지 않은 것입니다. 이때도 계정·프로필·관심 공고는 실제로 저장되고, 가상 공고에서는 Claude 다듬기 버튼이 숨겨집니다.

## 7. 첫 실행 후: 확인되지 않은 API 정보 바로잡기

이 코드를 만든 환경에서는 나라장터 API를 직접 호출할 수 없습니다. API 주소와 필드는 공공데이터포털 공식 페이지(2026-12-13에 읽음), 2026-12-01 첫 운영 수집 결과, 공개된 2차 자료 순으로 근거를 적었고, 공식 페이지나 운영 수집으로 확인하지 못한 것에만 `UNVERIFIED` 표시가 붙어 있습니다. 거의 모두 `lib/g2b/spec.ts` 한 파일에 모여 있습니다(파일에서 `UNVERIFIED`로 검색). 첫 수집 결과를 보고 아래 표대로 확인하세요.

| 증상(`collection_runs.error` 또는 로그) | 뜻 | 할 일 |
| --- | --- | --- |
| 코드 `30`, `20`, `31`, `32`, `29` (서비스키 미등록·미승인·만료, 차단 IP) | 키가 이 API에 활용신청·승인되지 않음 | 공공데이터포털 마이페이지에서 **조달청_나라장터 입찰공고정보서비스**(데이터 15129394)와 **사전규격정보서비스**(15129437)의 활용신청과 승인 상태를 확인합니다. 승인 직후에는 반영까지 시간이 걸릴 수 있습니다 |
| 코드 `12` 또는 HTTP 404 | 서비스 주소나 오퍼레이션 이름이 다름 | `spec.ts`의 `BID_SERVICE`, `PRESPEC_SERVICE`, `OPS`를 활용가이드와 대조해 고칩니다 |
| 코드 `07` (입력범위값 초과) | 조회기간이나 페이지 크기 제한이 다름 | `MAX_SPAN_DAYS`, `PAGE_SIZE`를 고칩니다. 코드 `07`을 받은 오퍼레이션만 페이지 크기를 999에서 100으로 낮춰 한 번 재시도하고, 성공하면 그 실행 동안 그 크기를 씁니다 |
| `status`가 `warning`이고 "평일인데 등록 공고가 0건" | 조회 조건(기간 형식, 조회 구분, 필드)이 틀렸을 가능성 | `INQRY_DIV`, 기간 형식, `BID_SERVICE` 주소를 확인합니다 |
| `status`가 `warning`이고 "받은 공고를 하나도 읽지 못함(공고번호·공고명 없음)" | 공고번호·차수·공고명 필드 이름이 다름 | `BID_FIELDS`의 `no`, `ord`, `title`을 `bids.raw`가 아니라 로그의 응답과 대조합니다(저장된 공고가 없으므로) |
| `status`가 `warning`이고 "평일인데 SW 공고가 0건: 분류 조건 확인 필요" | SW 공고 판별에 쓰는 필드 이름이 다름 | `BID_FIELDS`의 `infoBiz`, `swBiz`, `workType`과 면허제한(`LICENSE_FIELDS`)을 확인합니다 |
| `bids`에 낙찰하한율, 배정예산, 변경일시, 공고 종류, 사전규격 번호가 비어 있음 | 해당 필드 이름이 다름 | `bids.raw`(API 원본 응답)에서 실제 필드 이름을 찾아 `BID_FIELDS`를 고칩니다 |
| `경고:` 뒤에 `getBidPblancListInfoLicenseLimit 기간 조회 실패` 또는 `…PrtcptPsblRgn 기간 조회 실패` | 면허제한·참가지역의 기간 조회가 거부됨 | 동작에는 문제없습니다. 공고마다 따로 조회하며 한 번에 최대 40건으로 제한됩니다. 활용가이드에서 `RANGE_INQRY_DIV`를 확인합니다 |
| 공고의 첨부 목록이 비어 있음 | 첨부파일 오퍼레이션이나 필드 이름이 다름 | `OPS.bidAttachments`, `ATTACHMENT_FIELDS`를 확인합니다 |
| 로그의 `기초금액 failed`, 또는 마감 직전 적격심사 공고의 `base_price`가 계속 비어 있음 | 기초금액 오퍼레이션이나 필드 이름이 다름 | `OPS.bidBasisAmountServc`, `BASIS_FIELDS`(`bssamt`)를 확인합니다. 실패해도 목록 수집에는 영향이 없고, 계산기는 추정가격 × 1.1로 가정합니다 |
| `extraction_meta.last_error`에 `허용하지 않는 호스트(...)` | 첨부가 다른 도메인에서 내려옴 | 공식 도메인인지 확인한 뒤 3장의 `BIDPILOT_ATTACHMENT_HOSTS`에 추가합니다 |

**2026-12-13 공공데이터포털 공식 페이지로 확인한 것**: 입찰공고정보서비스(15129394) End Point `https://apis.data.go.kr/1230000/ad/BidPublicInfoService02`(수정일 2026-11-10), 상세기능 29개 중 첨부파일정보조회·면허제한정보조회·참가가능지역정보조회·용역조회, 2026-11-10부터 모든 오퍼레이션 조회기간 7일, 개발계정 트래픽 1,000, 게이트웨이 오류 코드표(01, 04, 05, 10, 12, 20, 22, 23, 29, 30, 31). 사전규격정보서비스(15129437)는 주소가 `.../ao/HrcspSsstndrdInfoService`(02 없음)이고 마지막 수정일이 2026-08-10이라 이번 개편 대상이 아닙니다. 공식 페이지에는 오퍼레이션 이름(끝의 `02`)과 응답 필드가 나오지 않아, 이 부분은 첫 운영 수집과 2차 자료로 확인했습니다.

**기존 주소 중단 일정**: 기존 주소(`BidPublicInfoService`)는 2026-11-03 공공데이터포털 공지 후 90일, 즉 2027-02-01 무렵 중단된다는 것이 여러 개발자 저장소의 공통된 설명입니다. 공지 원문은 확인하지 못했습니다. 수집기는 이미 v1.3 주소를 먼저 쓰므로 중단돼도 수집은 이어지고, 기존 주소는 그 뒤 `BID_SERVICE`에서 지우면 됩니다.

**2026-12-01 첫 수집에서 확인된 것** (`lib/g2b/spec.ts` 머리말에 기록): v1.3 주소, 999건 페이지, 면허제한·참가가능지역 기간 조회, 첨부파일 오퍼레이션, 그리고 낙찰하한율·배정예산·공고 종류·변경일시·용역구분·정보화사업 여부·사전규격 번호·공고 URL·공공조달분류 필드. 직찰 공고는 입찰마감일시가 비어 있어 개찰일시를 마감으로 씁니다. SW 공고 판별은 공공조달분류 대분류 "ICT 서비스"를 기준으로 하고, 다른 분류는 업종 1468, 정보화사업, 분명한 SW 작업 공고명일 때만 남깁니다. 2026-12-04에는 저장된 응답에서 기술·가격 배점 필드(`techAbltEvlRt`, `bidPrceEvlRt`)를 확인했습니다. 모든 공고에 있고, 협상 공고에만 값(90 : 10, 80 : 20, 70 : 30, 60 : 40)이 들어 있습니다.

**2026-12-13 운영 DB에 저장된 원본 응답으로 확인한 것** (읽기 전용 조회, 공고 2,732건·면허제한 4,004행·사전규격 848건): 낙찰방법(`sucsfbidMthdNm`, "계약방법-낙찰방법" 형식)·변경 사유(`chgNtceRsn`)·공고 URL(`bidNtceUrl`)은 모든 공고에 있습니다. 면허제한 값은 모두 `이름/네 자리 코드` 형식이고, 허용업종 목록은 `[이름/코드],[이름/코드]` 형식으로 일부 행에만 들어 있습니다. 사전규격의 관련 공고번호 목록은 차수 없이 쉼표로 구분되고, 규격서 URL(`specDocFileUrl1..5`)과 SW사업 여부(`swBizObjYn`)가 있습니다. SW사업 여부는 입찰공고에는 한 건도 없어서, 공고의 SW 판별은 정보화사업 여부·업종 1468·공공조달분류·공고명으로 합니다. 첨부파일 오퍼레이션은 이날까지 파일을 한 건도 저장하지 못했습니다. 업무구분코드(`bsnsDivCd`)는 이날 배포부터 보내기 시작했으니, 다음 수집 뒤 공고의 첨부 목록이 채워지는지 확인하세요.

`UNVERIFIED` 항목(공식 페이지, 첫 수집, 운영 DB 원본 응답으로 확인되지 않은 것만 남아 있음):

| 위치 | 내용 |
| --- | --- |
| `spec.ts` `ATTACHMENT_PARAMS` | 첨부파일 오퍼레이션의 업무구분코드 `bsnsDivCd=5`(용역). 2차 자료에 필수라고 나와 있어 보냄. 필요 없는 오퍼레이션이면 무시됨 |
| `spec.ts` `OPS.bidBasisAmountServc`, `BASIS_FIELDS` | 용역 기초금액조회 오퍼레이션 이름과 기초금액 필드(`bssamt`). 2차 자료(개발자 저장소 2곳)로만 확인, 운영 키로 아직 받아 본 적 없음 |
| `spec.ts` `RESULT_CODES` | 공식 오류 코드표에 없는 코드 02, 06, 08, 11, 21, 32, 33 |
| `spec.ts` `LICENSE_FIELDS` | 제한그룹(서로 다른 그룹은 "또는") 의미. 운영 데이터와 어긋나지 않지만 공식 근거가 없음 |
| `spec.ts` `ATTACHMENT_FIELDS` | 첨부파일 행 필드 이름 후보. 운영에서 첨부 행을 아직 한 번도 받지 못함 |
| `lib/g2b/envelope.ts` | 오류 응답을 감싸는 최상위 키 이름(어떤 키든 처리하므로 동작에는 영향 없음) |
| `lib/g2b/normalize.ts` | 면허제한 그룹 의미가 불확실해서, 여러 업종이 걸린 공고는 확인필요로 둠 |
| `lib/domain/format.ts` `KR_WEEKDAY_HOLIDAYS` | 2026~2027년 공휴일 목록(평일 0건 경고에서 휴일을 빼고, 오늘 공고 화면의 영업일 계산에서 휴일을 건너뜀). 목록에 없는 해는 주말만 건너뜀 |

고치는 방법:

1. 문제가 된 `collection_runs` 행의 `error` 내용과, 필요하면 공고 한 건의 `raw` 값을 복사합니다. 둘 다 키 값을 담지 않습니다. 오류 메시지에서는 키를 가립니다.
2. Claude Code 새 세션에 붙여 넣고 "`lib/g2b/spec.ts`를 이 실제 응답에 맞게 고쳐 줘"라고 요청합니다. 키 값은 붙여 넣지 마세요.
3. 고친 줄의 `UNVERIFIED` 표시를 지우고 출처를 "첫 실행 응답(날짜)"으로 적은 뒤, 테스트(`npm test`)가 통과하면 배포합니다.
4. 확인된 항목이 맞으면 표시만 지워도 됩니다. 기존 주소(`BidPublicInfoService`)는 2027-02-01 무렵 중단될 예정이니, 로그에 `api v1.3/...`이 계속 나오는지 확인하세요. 기존 주소로 넘어간 로그가 보이면 키의 v1.3 활용신청부터 확인합니다.
5. 999건 페이지가 동작하는 것이 확인되면(`requests.byOperation`이 작게 나옴) 수집을 하루 6회로 늘려도 호출 한도 안에 들어옵니다. `vercel.json`의 `g2b-collect` 일정을 바꾸면 됩니다.

## 8. 고객을 받기 전에

- [`docs/AUTH.md`](AUTH.md) 2장: 자체 SMTP와 발송 한도.
- [`docs/AUTH.md`](AUTH.md) 3장: 초대한 사람만 쓰게 하려면 `BIDPILOT_SIGNUPS=closed`.
- GitHub에서 `main` 브랜치 보호를 켭니다(Settings → Branches → Add rule, 또는 Rulesets). `main`이 Vercel 프로덕션 브랜치라 `main`에 들어간 커밋은 곧 운영에 배포됩니다. 권장: 풀 리퀘스트로만 병합, 상태 검사 `typecheck · test · build` 통과 필수, 강제 푸시·삭제 금지.
- 콘텐츠 보안 정책(CSP)이 막은 것이 있으면 브라우저 개발자 도구 콘솔에 `Content-Security-Policy` 오류로 나옵니다. 새 외부 스크립트나 출처를 쓰기 시작했다면 `lib/security/csp.ts`에 추가합니다.
- Vercel Hobby 플랜은 함수 실행량 한도가 작고 일정이 최대 15분 늦게 시작합니다. 첨부 추출이 하루 종일 돌기 때문에, 파일럿 고객을 받기 전에는 Pro 플랜을 권합니다.
