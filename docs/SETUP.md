# 실데이터 전환 설정 (소유자용)

코드는 준비되어 있고, Vercel에는 환경 변수 다섯 개(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATA_GO_KR_SERVICE_KEY`, `ANTHROPIC_API_KEY`)가 들어가 있습니다. 아래 순서대로 하면 가상 데모 화면이 나라장터 실데이터로 바뀝니다.

- 키 값은 Vercel과 Supabase 대시보드에만 둡니다. 저장소, 대화, 이슈, 스크린숏에 붙여 넣지 마세요. 개발과 테스트에는 키 값이 필요 없습니다. 코드는 실행할 때 환경 변수를 읽기만 하고, 값이 없으면 데모 데이터로 동작합니다.
- 각 단계 끝의 **확인**을 보고 다음 단계로 넘어가세요.

## 0. 프로덕션 배포

이 코드는 `next-app` 브랜치에 있습니다. 정기 수집(Vercel Schedules)은 **프로덕션 배포에서만 자동으로 켜집니다**. 미리보기(Preview) 배포에서는 꺼진 채로 등록되므로, 같은 Supabase에 미리보기와 운영이 동시에 쓰는 일은 없습니다.

1. GitHub에서 `next-app`을 Vercel 프로덕션 브랜치(보통 `main`)에 병합합니다.
2. Vercel 대시보드 → 프로젝트 → **Deployments**에서 새 프로덕션 배포가 **Ready**가 될 때까지 기다립니다.

**확인:** 운영 주소를 열면 오늘 공고 화면의 "브리핑" 옆에 "가상 데이터" 표시가 있습니다. 이 단계에서는 정상입니다. 공고가 수집되면 "실데이터"로 바뀝니다.

## 1. 데이터베이스 만들기 (SQL Editor)

Supabase 대시보드 → 프로젝트 → **SQL Editor** → **New query**에서 아래 파일을 **번호 순서대로 하나씩** 실행합니다. 파일 내용을 전부 복사해 붙여 넣고 **Run**을 누릅니다.

| 순서 | 파일 | 내용 |
| --- | --- | --- |
| 1 | `supabase/migrations/0001_init.sql` | 테이블(`bids`, `prespecs`, `collection_runs`, `profiles`, `watchlist`)과 행 수준 보안 |
| 2 | `supabase/migrations/0002_auth_access.sql` | 테이블 권한 재설정, 프로필 크기 상한, 색인, `last_collected_at()` 함수 |
| 3 | `supabase/migrations/0003_ai_usage.sql` | Claude 초안 사용 횟수 테이블 `ai_usage`와 `consume_ai_call()` 함수 |

- `0001`은 **한 번만** 실행합니다. 두 번 실행하면 `relation "bids" already exists` 오류가 납니다. 이 오류가 나면 이미 적용된 것이니 다음 파일로 넘어가세요.
- `0002`, `0003`은 여러 번 실행해도 안전합니다.
- 실행 후 Supabase 데이터베이스 린터(Advisors)가 `last_collected_at`을 "anon이 실행할 수 있는 SECURITY DEFINER 함수"로 표시할 수 있습니다. 의도한 설정입니다. 이 함수는 입력을 받지 않고 마지막 수집 시각 하나만 돌려줍니다.

**확인:** 왼쪽 **Table Editor**에 `bids`, `prespecs`, `collection_runs`, `profiles`, `watchlist`, `ai_usage` 여섯 테이블이 보입니다.

## 2. 로그인 주소 설정 (Supabase Auth)

Supabase 대시보드 → **Authentication → URL Configuration**에서 설정합니다. 자세한 설명과 이메일 발송 설정은 [`docs/AUTH.md`](AUTH.md)에 있습니다.

| 항목 | 값 |
| --- | --- |
| Site URL | `https://<운영 도메인>` |
| Redirect URLs | `https://<운영 도메인>/auth/callback**` |
| | `https://<프로젝트>-*-<팀 슬러그>.vercel.app/auth/callback**` (미리보기 배포에서도 로그인하려면) |
| | `http://localhost:3000/auth/callback**` (로컬 개발을 할 때만) |

- 끝의 `**`를 빼면 안 됩니다. 로그인 링크에는 `?next=...`가 붙는데, Supabase는 쿼리 문자열까지 비교합니다.
- 파일럿 고객을 초대하기 전에 [`docs/AUTH.md`](AUTH.md) 2장(자체 SMTP와 발송 한도)과 3장(초대한 사람만 가입)을 마치세요. Supabase 기본 메일은 시간당 몇 통만 보내고, 팀 구성원 주소로만 보냅니다.

**확인:** 운영 주소의 `/login`에서 본인 이메일로 로그인 링크를 받아 열면, 왼쪽 메뉴 아래(휴대폰에서는 회사 프로필 화면)에 이메일 주소가 표시됩니다.

## 3. 추가 환경 변수

**추가로 꼭 넣어야 하는 변수는 없습니다.**

- `CRON_SECRET`도 필요 없습니다. 수집과 추출 작업은 Vercel Schedules의 **비공개 함수**로 실행됩니다. 공개 주소가 없고 Vercel 스케줄러만 호출할 수 있으므로, 비밀값으로 막을 주소도 없습니다.
- 기존 다섯 변수가 **Production과 Preview** 둘 다에 들어가 있는지만 확인하세요(Vercel → 프로젝트 → **Settings → Environment Variables**). 서버 전용 세 개(`SUPABASE_SECRET_KEY`, `DATA_GO_KR_SERVICE_KEY`, `ANTHROPIC_API_KEY`)는 **Secret** 유형이어야 합니다. Secret은 저장 후 다시 볼 수 없고, `vercel env pull`로도 내려받을 수 없습니다. `NEXT_PUBLIC_`으로 시작하는 두 개는 브라우저에 공개되는 값이라 Config 유형입니다.
- 필요할 때만 넣는 선택 변수입니다. 비밀값이 아니므로 Config 유형으로 넣습니다.

| 이름 | 기본값 | 용도 |
| --- | --- | --- |
| `BIDPILOT_AI_DAILY_LIMIT` | `20` | 로그인 사용자 한 명이 하루(한국 시간)에 Claude 초안·품의서 다듬기를 부를 수 있는 횟수(1~1000) |
| `BIDPILOT_WRITE_MODEL` | `claude-sonnet-5-5` | 초안·품의서 문장 모델 |
| `BIDPILOT_EXTRACT_MODEL` | `claude-haiku-5-5` | 첨부 문서 자격요건 추출 모델 |
| `BIDPILOT_ATTACHMENT_HOSTS` | (없음) | 첨부 다운로드를 허용할 호스트 추가. 쉼표로 구분. `g2b.go.kr`, `pps.go.kr`와 그 하위 도메인은 기본 허용 |

- 변수를 추가하거나 바꾼 뒤에는 **Deployments → 최신 프로덕션 배포 → Redeploy**를 해야 반영됩니다. `NEXT_PUBLIC_` 변수는 빌드할 때 화면 코드에 들어가므로 특히 그렇습니다.
- 참고로, 나중에 다른 기능 때문에 임의의 비밀값(32자 이상)이 필요해지면 터미널에서 `openssl rand -base64 32`로 만들고, 같은 화면에서 Production과 Preview에 Secret 유형으로 넣습니다. 지금은 필요 없습니다.

## 4. 첫 수집 실행

정기 일정은 한국 시간 기준입니다. Hobby 플랜에서는 일정 시각부터 최대 15분, Pro 플랜에서는 최대 1분 늦게 시작합니다.

| 일정 이름 | 시각(한국 시간) | 작업 |
| --- | --- | --- |
| `g2b-collect` | 매일 07:10, 12:10, 17:10, 21:10 | 최근 48시간의 용역 입찰공고(등록·변경)와 사전규격 수집, SW 공고만 저장 |
| `g2b-extract` | 매일 07:40, 12:40, 17:40, 21:40 | 마감 전 공고의 첨부 문서를 읽어 참가자격 추출(한 번에 최대 12건) |

다음 일정을 기다리지 않고 바로 실행하려면:

1. Vercel 대시보드 → 프로젝트 → **Schedules** → `g2b-collect` → **Run Schedule**. Vercel CLI를 쓴다면 `vercel schedules invoke g2b-collect`도 같습니다.
2. 실행 기록(Executions)이 **성공**으로 바뀌면(보통 1~4분), 같은 방법으로 `g2b-extract`를 실행합니다.

- 수집 주소를 `curl`로 직접 부르는 방법은 없습니다(위 3장의 비공개 함수 설명). 수동 실행은 대시보드나 CLI로만 합니다.
- 20분 안에 시작된 수집이 있으면 새 수집은 건너뜁니다. 두 번 눌러도 중복 수집되지 않습니다.

### (선택) 지난 2주치 한 번에 채우기

정기 수집은 최근 48시간만 봅니다. 그래서 첫날에는 이틀 안에 올라온 공고만 보입니다. 이미 며칠 전에 올라와 아직 마감 전인 공고까지 바로 보려면, 본인 PC에서 한 번만 아래처럼 실행합니다(Node.js 22 필요).

1. 저장소 폴더에서 `.env.example`을 `.env.local`로 복사하고, `DATA_GO_KR_SERVICE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` 세 값을 직접 입력합니다. Secret 유형이라 `vercel env pull`로는 받을 수 없습니다. `.env.local`은 저장소에 올라가지 않습니다(`.gitignore`).
2. 먼저 저장 없이 시험합니다. 공공데이터포털 키만 씁니다.

   ```bash
   npm install
   npm run collect:once -- --dry-run --hours 336
   ```

3. 결과가 정상이면 실제로 저장합니다.

   ```bash
   npm run collect:once -- --hours 336
   ```

4. 끝나면 `.env.local`을 지웁니다.

`--hours 336`은 14일입니다. 공공데이터포털 조회기간 제한(7일)에 맞게 자동으로 나눠 조회합니다. 출력과 로그에 키 값은 나오지 않습니다.

## 5. 결과 확인

**Supabase → Table Editor**

- `collection_runs`: 수집 한 번에 행이 네 개 생깁니다(`track`이 `bids-registered`, `bids-changed`, `prespecs-registered`, `prespecs-changed`). 추출 작업은 `job`이 `extract`인 행 하나입니다.
  - `status`가 `ok`면 성공, `error`면 실패입니다. `running`이 오래 남아 있으면 시간 초과로 중간에 끊긴 것입니다.
  - `fetched / kept / upserted`: API에서 받은 건수 / SW 공고로 남긴 건수 / 저장한 건수.
  - `error` 칸에는 실패 사유가 들어갑니다. `ok`인데 `경고:`로 시작하는 내용이 있으면, 일부 보조 조회(면허제한, 참가지역, 첨부)가 대체 방식으로 처리된 것입니다.
- `bids`: 수집된 SW 공고. `requirements_status`가 `api_only`(API 정보만 반영)에서 추출 후 `extracted`(첨부 분석 완료), `failed`, `unsupported`(읽을 수 없는 형식)로 바뀝니다. 실패 사유는 `extraction_meta`의 `error`에 있습니다.
- `prespecs`: 수집된 SW 사전규격.

SQL Editor에서 한 번에 보려면:

```sql
select job, track, status, fetched, kept, upserted, error, started_at, finished_at
from public.collection_runs order by id desc limit 20;

select requirements_status, count(*) from public.bids group by 1;
```

**Vercel → Schedules → 일정 → Executions**, 또는 **Logs**(함수 로그)에서 `[collect]`, `[extract]`로 시작하는 한 줄 요약을 볼 수 있습니다. 예: `[collect] ok in 42s — bids-registered ok 812/37/37; ...`

**운영 화면**: 마감 전 공고가 한 건 이상 저장되면 오늘 공고 화면의 표시가 "실데이터 · 마지막 수집 …"으로 바뀌고, 아래쪽에 출처 "조달청 나라장터(공공데이터포털)"가 나옵니다. 계속 "가상 데이터"라면 `bids`에 마감 전 공고가 없거나, Supabase 환경 변수가 이 배포에 들어가지 않은 것입니다.

## 6. 첫 실행 후: 확인되지 않은 API 정보 바로잡기

이 코드를 만든 환경에서는 공공데이터포털(data.go.kr)에 접속할 수 없었습니다. 그래서 API 주소와 응답 필드 이름 일부는 공개된 2차 자료로 정했고, 코드에 `UNVERIFIED` 표시가 붙어 있습니다. 모두 `lib/g2b/spec.ts` 한 파일에 모여 있습니다. 첫 수집 결과를 보고 아래 표대로 확인하세요.

| 증상(`collection_runs.error` 또는 로그) | 뜻 | 할 일 |
| --- | --- | --- |
| 코드 `30`, `20`, `31`, `32` (서비스키 미등록·미승인·만료) | 키가 이 API에 활용신청·승인되지 않음 | 공공데이터포털 마이페이지에서 **조달청_나라장터 입찰공고정보서비스**(데이터 15129394)와 **사전규격정보서비스**(15129437로 추정)의 활용신청과 승인 상태를 확인합니다. 승인 직후에는 반영까지 시간이 걸릴 수 있습니다 |
| 코드 `12` 또는 HTTP 404 | 서비스 주소나 오퍼레이션 이름이 다름 | `spec.ts`의 `BID_SERVICE`, `PRESPEC_SERVICE`, `OPS`를 활용가이드와 대조해 고칩니다 |
| 코드 `07` (입력범위값 초과) | 조회기간이나 페이지 크기 제한이 다름 | `MAX_SPAN_DAYS`, `PAGE_SIZE`를 고칩니다. 페이지 크기는 이미 999에서 100으로 한 번 자동으로 낮춰 재시도합니다 |
| `fetched`는 있는데 `kept`가 0 | SW 공고 판별에 쓰는 필드 이름이 다름 | `BID_FIELDS`의 `infoBiz`, `swBiz`, `workType`과 면허제한(`LICENSE_FIELDS`)을 확인합니다 |
| `bids`에 낙찰하한율, 배정예산, 변경일시, 공고 종류, 사전규격 번호가 비어 있음 | 해당 필드 이름이 다름 | `bids.raw`(API 원본 응답)에서 실제 필드 이름을 찾아 `BID_FIELDS`를 고칩니다 |
| `경고:` 뒤에 `getBidPblancListInfoLicenseLimit 기간 조회 실패` 또는 `…PrtcptPsblRgn 기간 조회 실패` | 면허제한·참가지역의 기간 조회가 거부됨 | 동작에는 문제없습니다. 공고마다 따로 조회하며 한 번에 최대 40건으로 제한됩니다. 활용가이드에서 `RANGE_INQRY_DIV`를 확인합니다 |
| 공고의 첨부 목록이 비어 있음 | 첨부파일 오퍼레이션이나 필드 이름이 다름 | `OPS.bidAttachments`, `ATTACHMENT_FIELDS`를 확인합니다 |
| `extraction_meta.error`에 `허용하지 않는 호스트(...)` | 첨부가 다른 도메인에서 내려옴 | 공식 도메인인지 확인한 뒤 3장의 `BIDPILOT_ATTACHMENT_HOSTS`에 추가합니다 |

`UNVERIFIED` 표시 위치(파일:줄):

| 위치 | 내용 |
| --- | --- |
| `lib/g2b/spec.ts:64` | 입찰공고 서비스 v1.3 주소 `BidPublicInfoService02`와 오퍼레이션 이름 끝의 `02`. 실패하면 기존 주소로 자동 전환 |
| `lib/g2b/spec.ts:74` | 사전규격 데이터셋 번호 15129437 |
| `lib/g2b/spec.ts:76` | 사전규격 서비스는 `02` 개편 대상이 아니라는 정보 |
| `lib/g2b/spec.ts:90` | 첨부파일 오퍼레이션 `getBidPblancListInfoAtchFileInfo02`(v1.3 주소에서만 호출) |
| `lib/g2b/spec.ts:114` | 면허제한·참가지역 오퍼레이션의 기간 조회(inqryDiv=1) 지원 여부 |
| `lib/g2b/spec.ts:128` | 페이지 크기 999 허용 |
| `lib/g2b/spec.ts:133` | 개발계정 일일 호출 한도(오퍼레이션당 1,000회) |
| `lib/g2b/spec.ts:144` | 출처가 표시되지 않은 결과 코드들 |
| `lib/g2b/spec.ts:175`–`190` | 목록 필드: 낙찰방법, 배정예산, 낙찰하한율, 공고 종류, 변경일시, 변경 사유, 공고 URL, 용역구분, 정보화사업 여부, SW사업 여부, 사전규격 번호 |
| `lib/g2b/spec.ts:202`–`206` | 면허제한 값 형식(`이름/코드`), 허용업종 목록 형식, 제한그룹(서로 다른 그룹은 "또는") 의미 |
| `lib/g2b/spec.ts:218` | 첨부파일 행 필드 이름 후보 |
| `lib/g2b/spec.ts:238`, `241` | 사전규격의 관련 공고번호 목록 형식, 규격서 URL 필드 |
| `lib/g2b/prespec.ts:26` | 사전규격 대체 사업명 필드 |
| `lib/g2b/envelope.ts:8` | 오류 응답을 감싸는 최상위 키 이름(어떤 키든 처리하므로 동작에는 영향 없음) |
| `lib/g2b/normalize.ts:283` | 면허제한 그룹 의미가 불확실해서, 여러 업종이 걸린 공고는 확인필요로 둠 |

고치는 방법:

1. 문제가 된 `collection_runs` 행의 `error` 내용과, 필요하면 공고 한 건의 `raw` 값을 복사합니다. 둘 다 키 값을 담지 않습니다. 오류 메시지에서는 키를 가립니다.
2. Claude Code 새 세션에 붙여 넣고 "`lib/g2b/spec.ts`를 이 실제 응답에 맞게 고쳐 줘"라고 요청합니다. 키 값은 붙여 넣지 마세요.
3. 고친 줄의 `UNVERIFIED` 표시를 지우고 출처를 "첫 실행 응답(날짜)"으로 적은 뒤, 테스트(`npm test`)가 통과하면 배포합니다.
4. 확인된 항목이 맞으면 표시만 지워도 됩니다. 기존 주소(`BidPublicInfoService`)는 2027년 2월 무렵 중단될 예정이라는 정보가 있으니, v1.3 주소가 동작하는지(로그의 `api v1.3/...`)를 꼭 확인하세요.
