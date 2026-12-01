# 로그인(Supabase Auth) 설정

입찰파일럿은 이메일로 받은 6자리 코드로 로그인합니다. 로그인은 선택 사항입니다. 로그인하지 않으면 회사 프로필과 관심 공고가 브라우저에만 저장되고, 로그인한 뒤 저장한 값은 계정(`profiles`, `watchlist` 테이블)에 저장됩니다. 로그인 전에 브라우저에 저장한 값은 계정으로 옮겨지지 않고 그 브라우저에만 남습니다. 앱 화면의 로그인 링크는 지금 화면의 경로와 쿼리를 `/login?next=`로 넘겨, 로그인하면 보던 화면으로 돌아갑니다. 아래 설정은 Supabase 대시보드에서 프로젝트 소유자가 한 번 해 두어야 합니다.

## 1. URL 설정 (필수)

**Authentication → URL Configuration**

| 항목 | 값 |
| --- | --- |
| Site URL | 운영 주소. 예: `https://<운영 도메인>` (Vercel 프로덕션 도메인 또는 연결한 도메인) |
| Redirect URLs | `https://<운영 도메인>/auth/callback**` |
| | `https://<프로젝트>-*-<팀 슬러그>.vercel.app/auth/callback**` (Vercel 미리보기 배포) |
| | `http://localhost:3000/auth/callback**` (로컬 개발, 필요할 때만) |

- 로그인은 코드로 하지만, 초대 메일 같은 링크는 `<지금 주소>/auth/callback?next=<돌아갈 경로>`로 돌아옵니다. Supabase는 허용 목록을 **쿼리 문자열까지 포함해** 비교하므로 끝의 `**`가 있어야 `?next=...`가 붙은 주소도 통과합니다.
- 허용 목록에 없는 주소는 Site URL로 대체됩니다. 이때 링크가 `/?code=...`로 도착하면 `proxy.ts`가 `/auth/callback`으로 넘겨 로그인은 되지만, 미리보기 배포에서 요청한 링크가 운영 주소로 열리게 됩니다. 미리보기에서도 로그인하려면 두 번째 줄을 꼭 넣으세요.
- 미리보기 주소 형식은 Vercel 프로젝트 설정의 Domains에서 확인합니다.

## 2. 이메일 발송 (파일럿 고객 초대 전 필수)

- Supabase 기본 메일 발송은 시험용입니다. **시간당 몇 통 수준의 매우 낮은 발송 한도**가 있고, 조직(팀) 구성원 주소로만 보내도록 제한되어 있습니다. 이 상태로 고객을 초대하면 "메일을 너무 자주 요청했어요" 또는 "이 주소로는 아직 로그인 메일을 보낼 수 없어요" 오류가 납니다.
- 고객을 초대하기 전에 **Authentication → Emails → SMTP Settings**에서 자체 SMTP(예: Amazon SES, Resend, Postmark, 회사 메일 서버)를 연결하고, **Authentication → Rate Limits**에서 이메일 발송 한도를 필요한 만큼 올리세요. 보내는 주소의 도메인에 SPF, DKIM을 설정해야 스팸함으로 덜 갑니다.
- 메일 템플릿(**Confirm signup**, **Magic Link**)은 4장의 코드 템플릿을 씁니다. 제목 예: "입찰파일럿 로그인 코드".
- 로그인 화면은 코드가 1시간 뒤 만료된다고 안내합니다. **Authentication → Providers → Email**의 Email OTP Expiration을 기본값(3600초)과 다르게 바꾸면 `app/login/LoginForm.tsx`의 안내 문구도 함께 고치세요.

## 3. 누가 가입할 수 있는가

- 기본 설정에서는 이메일 주소만 있으면 누구나 첫 로그인과 함께 계정이 만들어집니다. 각 계정은 행 수준 보안 때문에 자기 프로필과 관심 공고만 읽고 쓸 수 있습니다.
- 초대한 고객만 쓰게 하려면 두 가지를 함께 하세요.
  1. Vercel 환경 변수 `BIDPILOT_SIGNUPS`를 `closed`로 두고 다시 배포합니다. 로그인 화면이 "초대받은 주소로만 로그인할 수 있다"고 안내하고, 로그인 코드는 이미 계정이 있는 주소에만 갑니다. 어떤 주소가 가입되어 있는지는 화면에 드러나지 않습니다. 없는 주소, 너무 자주 요청한 주소, 메일을 보낼 수 없는 주소 모두 같은 최소 시간(약 2초) 뒤에 같은 "보냈어요" 화면을 받습니다. 로그인 서버에 연결하지 못했을 때와, 같은 IP에서 너무 자주 요청했을 때만 따로 안내합니다.
  2. Supabase **Authentication → Sign In / Providers**에서 "Allow new users to sign up"도 끕니다. 공개 키로 Supabase에 직접 가입하는 길까지 막습니다.
- 대시보드 설정만 끄고 `BIDPILOT_SIGNUPS`를 `open`으로 두면, 없는 주소에는 "초대받은 이메일 주소로만…"이, 있는 주소에는 "보냈어요"가 나와서 가입 여부가 드러납니다. 두 설정을 함께 바꾸세요.
- 가입이 열려 있는 동안에는 가입한 지 7일이 안 된 계정의 Claude 하루 호출이 `BIDPILOT_AI_NEW_ACCOUNT_DAILY_LIMIT`(기본 5회)로 제한됩니다([`SETUP.md`](SETUP.md) 3장).
- 고객은 **Authentication → Users → Invite user**로 초대합니다.
- 대시보드 초대 메일의 기본 링크는 서버가 읽을 수 없는 형식(주소의 `#` 뒤 토큰)으로 도착해 바로 로그인되지 않습니다. **Invite user** 템플릿의 링크를 `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=invite`로 바꾸거나, 초대한 고객에게 `/login`에서 같은 주소로 로그인 코드를 받으라고 안내하세요.

## 4. 메일 템플릿: 6자리 코드 (필수)

로그인은 메일로 받은 **6자리 코드**를 로그인 화면에 입력하는 방식입니다. 휴대폰에서 메일을 열고 PC 화면에 숫자만 입력해도 됩니다.

Supabase 기본 템플릿에는 코드가 없고 링크만 있습니다. 그 링크는 요청한 브라우저에서만 로그인되고(시크릿 창이나 다른 기기에서 열면 `pkce_code_verifier_not_found`), 메일 보안 검사기가 링크를 먼저 열면 써 버립니다. 그래서 **Authentication → Emails**에서 **Magic Link**와 **Confirm signup** 두 템플릿을 아래처럼 **코드만** 넣어 바꿉니다. 처음 가입하는 주소는 Confirm signup, 이미 가입한 주소는 Magic Link 메일을 받습니다.

| 템플릿 | 제목 | 본문 파일 |
| --- | --- | --- |
| **Magic link or OTP** | `[입찰파일럿] 로그인 코드` | [`docs/email-templates/login-code.html`](email-templates/login-code.html) |
| **Confirm signup** | `[입찰파일럿] 가입 확인 코드` | [`docs/email-templates/signup-code.html`](email-templates/signup-code.html) |

본문 편집칸의 **Source**에 파일 내용을 통째로 붙여 넣고 저장합니다. 두 파일 모두 코드(`{{ .Token }}`)와 받는 주소(`{{ .Email }}`)만 쓰고 링크는 없습니다. 템플릿 수정은 **자체 SMTP를 연결해야** 할 수 있습니다(2장).

- 템플릿에 링크(`{{ .ConfirmationURL }}`이나 `token_hash` 링크)를 함께 넣지 마세요. 코드와 링크는 같은 일회용 토큰이라, 메일 검사기가 링크를 열면 코드도 함께 쓸 수 없게 됩니다.
- **Authentication → Sign In / Providers → Email**의 Email OTP Length는 기본값 6을 그대로 둡니다. 앱은 6~10자리를 받지만 화면 문구는 6자리 기준입니다. Email OTP Expiration(기본 3600초)을 바꾸면 `app/login/LoginForm.tsx`의 "1시간" 문구도 고치세요.
- 틀린 코드, 만료된 코드, 가입하지 않은 주소는 화면에서 같은 문구로 답합니다.
- **Authentication → Rate Limits**에서 **IP address forwarding**을 켜세요. 앱은 로그인 요청에 방문자 IP를 실어 보내는데(`lib/supabase/auth-client.ts`), 이 기능은 `SUPABASE_SECRET_KEY`가 **새 형식 비밀 키(`sb_secret_…`)일 때만** 동작합니다(예전 `eyJ…` service_role 키면 앱이 전달하지 않고 로그에 한 번 알립니다). 설정이 꺼져 있거나 키가 예전 형식이면 Supabase가 모든 방문자를 서버 IP 하나로 세서, 누군가 틀린 코드를 계속 넣으면 모두의 로그인이 잠시 막힐 수 있습니다.
- `/auth/callback`은 초대 메일(3장의 Invite user 템플릿)과 예전 형식의 링크를 처리합니다.

## 5. 데이터베이스

- `supabase/migrations/`의 SQL을 번호 순서대로 적용합니다(SQL Editor 또는 `supabase db push`). 순서와 확인 방법은 [`SETUP.md`](SETUP.md) 1장에 있습니다.
- `0002_auth_access.sql`은 테이블 권한을 의도한 범위로 다시 정하고, 프로필 크기 상한(256 KiB)과 색인을 추가하고, 화면 아래 "마지막 수집" 시각을 읽는 `last_collected_at()` 함수를 만듭니다. 이 함수는 `collection_runs` 테이블 전체가 아니라 성공한 수집 작업의 마지막 완료 시각 하나만 돌려줍니다. 적용 전에는 "마지막 수집" 시각만 표시되지 않습니다.
- Supabase 데이터베이스 린터가 이 함수를 "anon이 실행할 수 있는 SECURITY DEFINER 함수"로 표시할 수 있습니다. 의도한 것이며, 함수는 입력을 받지 않고 `search_path`가 고정되어 있습니다.

## 6. 환경 변수

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`는 빌드할 때 브라우저 코드에 들어갑니다. Vercel에서 값을 바꾸면 다시 배포해야 반영됩니다. `SUPABASE_SECRET_KEY`는 수집·추출 작업에서 쓰고, 방문자 요청(페이지, 저장)의 데이터 조회에는 쓰지 않습니다. 예외는 두 곳입니다. Claude 초안 라우트(`/api/ai/*`)는 로그인을 확인한 뒤 하루 사용 횟수를 세는 `consume_ai_call()` 함수만 이 키로 호출합니다(`0003_ai_usage.sql`). 로그인(`app/login`, `/auth/callback`)은 Supabase Auth 호출(코드 발송·확인)에만 이 키를 쓰는데, 방문자 IP를 함께 보내기 위해서입니다(4장). 이 키가 없으면 로그인은 공개 키로 그대로 동작합니다.
