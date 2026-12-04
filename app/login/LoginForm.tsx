"use client";

import { useActionState, useEffect, useRef, useState, type RefObject } from "react";
import { AlertCircle, KeyRound, Loader2, Mail, MailCheck } from "lucide-react";
import { requestMagicLink, verifyLoginCode, type CodeState, type LoginState } from "./actions";
import { loginHref } from "@/lib/supabase/redirect";
import styles from "./login.module.css";

// Email sign-in in two steps: send the mail, then type the 6-digit code from it.
// Both steps are plain form posts to server actions, so they work without
// JavaScript; both action states live here, so a no-JS postback of either form
// renders the right step with its error. With JavaScript the form also shows
// pending states, moves focus to each result, and remembers the address the
// last code went to (sessionStorage), so a reload or "이미 받은 코드가 있어요"
// returns to the code step without sending a new mail (which would void the
// earlier code).

const PENDING_KEY = "bidpilot.login.pending";
/** Codes expire after an hour (Supabase's default Email OTP Expiration). */
const PENDING_MS = 60 * 60 * 1000;

function rememberPending(email: string) {
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ email, at: Date.now() }));
  } catch {
    // Storage blocked (private mode, policies): the step just isn't restored.
  }
}

function readPending(): string | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { email?: unknown; at?: unknown };
    if (typeof v.email !== "string" || typeof v.at !== "number" || Date.now() - v.at > PENDING_MS) return null;
    return v.email;
  } catch {
    return null;
  }
}

function forgetPending() {
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // ignore
  }
}

/** `inviteOnly`: BIDPILOT_SIGNUPS=closed, so only addresses with an account get a code. */
export function LoginForm({ next, initialError, inviteOnly = false }: { next: string; initialError?: string; inviteOnly?: boolean }) {
  const initial: LoginState = initialError
    ? { status: "error", email: "", error: initialError }
    : { status: "idle", email: "" };
  const [state, emailAction, emailPending] = useActionState(requestMagicLink, initial);
  const [codeState, codeAction, codePending] = useActionState<CodeState, FormData>(verifyLoginCode, { status: "idle" });

  // The code step opened on the client without a new mail: "이미 받은 코드가 있어요"
  // or the address restored after a reload.
  const [codeFor, setCodeFor] = useState<string | null>(null);
  // Results the visitor left with "다른 주소로…": they stay closed until a new result arrives.
  const [closedEmail, setClosedEmail] = useState<LoginState | null>(null);
  const [closedCode, setClosedCode] = useState<CodeState | null>(null);
  // The address of the code step the visitor last left: a resend to it within a
  // minute keeps the earlier code (actions.ts, resend_of).
  const [lastCodeEmail, setLastCodeEmail] = useState("");

  const sentEmail = state.status === "sent" && closedEmail !== state ? state.email : null;
  const codeErrorEmail = codeState.status === "error" && codeState.email && closedCode !== codeState ? codeState.email : null;
  const codeEmail = codeErrorEmail ?? sentEmail ?? codeFor;

  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [hint, setHint] = useState<string | null>(null);

  // A new "sent" result: remember the address and move to the code field.
  // A new email error: back to the email field (it is described by its error).
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    if (state.status === "sent") {
      rememberPending(state.email);
      codeRef.current?.focus();
    } else if (state.status === "error") {
      emailRef.current?.focus();
    }
  }, [state]);

  // After a reload: return to the code step for the address the last code went to.
  useEffect(() => {
    if (initialError) return;
    const pending = readPending();
    if (pending) setCodeFor(pending);
  }, [initialError]);

  const backToEmail = () => {
    if (codeEmail) setLastCodeEmail(codeEmail);
    setClosedEmail(state);
    setClosedCode(codeState);
    setCodeFor(null);
    forgetPending();
    window.requestAnimationFrame(() => emailRef.current?.focus());
  };

  if (codeEmail) {
    const notice = state.status === "sent" && state.email === codeEmail ? state.notice : undefined;
    const justSent = sentEmail === codeEmail && !notice;
    return (
      <section className={`${styles.card} ${styles.sent}`} aria-labelledby="login-sent-title">
        <h2 id="login-sent-title" className={styles.sentTitle}>
          <MailCheck aria-hidden="true" size={22} /> {justSent ? "메일을 보냈어요" : "받은 코드 입력"}
        </h2>
        <p id="login-sent-message" role="status">
          <span className={styles.address}>{codeEmail}</span>
          {notice
            ? ` 주소로는 ${notice}`
            : justSent
              ? `${inviteOnly ? " 주소가 초대받은 주소라면 로그인 코드를 보냈어요." : " 주소로 로그인 코드를 보냈어요."} 메일에 있는 6자리 숫자를 입력하세요.`
              : " 주소로 받은 메일의 6자리 숫자를 입력하세요."}
        </p>
        <CodeForm
          email={codeEmail}
          next={next}
          state={codeState.email === codeEmail && closedCode !== codeState ? codeState : { status: "idle" }}
          action={codeAction}
          pending={codePending}
          inputRef={codeRef}
          onSubmitted={forgetPending}
          onFailed={rememberPending}
        />
        <ul className={styles.notes}>
          <li>휴대폰에서 메일을 열고 이 화면에 숫자만 입력해도 돼요.</li>
          <li>코드는 한 번만 쓸 수 있고 1시간 뒤 만료돼요. 새 코드를 받으면 앞서 받은 코드는 쓸 수 없어요.</li>
          <li>같은 주소로 1분 안에 다시 요청하면 새 메일이 가지 않아요. 앞서 받은 메일의 코드를 입력해 주세요.</li>
          {inviteOnly ? (
            <li>몇 분이 지나도 메일이 없으면 스팸함을 확인해 주세요. 그래도 없다면 아직 초대받지 않은 주소일 수 있으니 관리자에게 초대를 요청해 주세요.</li>
          ) : (
            <li>몇 분이 지나도 메일이 없으면 스팸함을 확인해 주세요.</li>
          )}
        </ul>
        {/* Without JavaScript the click handler does not run, so it is also a plain link back to the form. */}
        <a
          href={loginHref(next)}
          className={`link-btn ${styles.again}`}
          onClick={(e) => {
            e.preventDefault();
            backToEmail();
          }}
        >
          다른 주소로 보내거나 새 코드 받기
        </a>
      </section>
    );
  }

  const shownEmail = state.status === "sent" ? { ...state, status: "idle" as const } : state;
  const error = shownEmail.status === "error" ? shownEmail.error : null;

  return (
    <form action={emailAction} className={styles.card} noValidate aria-busy={emailPending}>
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="resend_of" value={lastCodeEmail} />
      <div className="field">
        <label htmlFor="login-email" className="field__label">
          업무용 이메일
        </label>
        <input
          ref={emailRef}
          id="login-email"
          name="email"
          type="email"
          className="input"
          // Key on the last result so a resend or an error restores what was typed.
          key={`${shownEmail.status}:${shownEmail.email}`}
          defaultValue={shownEmail.email}
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          placeholder="name@company.co.kr"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "login-email-error login-email-hint" : "login-email-hint"}
        />
        <p id="login-email-hint" className="field__hint">
          {inviteOnly
            ? "초대받은 이메일 주소로만 로그인할 수 있습니다. 이 주소로 6자리 로그인 코드를 보내며, 비밀번호는 필요하지 않습니다."
            : "이 주소로 6자리 로그인 코드를 보냅니다. 비밀번호는 필요하지 않습니다."}
        </p>
        {hint && (
          <p className="field__hint" role="status">
            {hint}
          </p>
        )}
      </div>
      {error && (
        <p id="login-email-error" className={styles.error} role="alert">
          <AlertCircle aria-hidden="true" size={16} /> {error}
        </p>
      )}
      <div className={styles.row}>
        <button type="submit" className={`btn btn--accent ${styles.submit}`} disabled={emailPending}>
          {emailPending ? <Loader2 aria-hidden="true" size={16} className="spin" /> : <Mail aria-hidden="true" size={16} />}
          {emailPending ? "보내는 중" : "로그인 코드 받기"}
        </button>
        <button
          type="button"
          className={`link-btn ${styles.again}`}
          onClick={() => {
            const input = emailRef.current;
            const typed = input?.value.trim() ?? "";
            // The same check the browser uses for type="email" (the form is noValidate).
            if (!typed || !input?.validity.valid) {
              setHint("코드를 받은 이메일 주소를 정확히 입력해 주세요.");
              emailRef.current?.focus();
              return;
            }
            setHint(null);
            setClosedCode(codeState);
            setCodeFor(typed);
            rememberPending(typed);
            window.requestAnimationFrame(() => codeRef.current?.focus());
          }}
        >
          이미 받은 코드가 있어요
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        {emailPending ? "로그인 메일을 보내는 중이에요." : ""}
      </p>
    </form>
  );
}

/** Step 2: the one-time code from the mail. A failed try keeps the typed digits, selected. */
function CodeForm({
  email,
  next,
  state,
  action,
  pending,
  inputRef,
  onSubmitted,
  onFailed,
}: {
  email: string;
  next: string;
  state: CodeState;
  action: (formData: FormData) => void;
  pending: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The saved address is dropped when a code is sent for checking (success redirects away)… */
  onSubmitted: () => void;
  /** …and saved again when the check fails, so a reload still returns to this step. */
  onFailed: (email: string) => void;
}) {
  const error = state.status === "error" ? state.error : null;
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    if (state.status === "error") {
      if (state.email) onFailed(state.email);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [state, inputRef, onFailed]);

  return (
    <form action={action} onSubmit={onSubmitted} className={styles.codeForm} noValidate aria-busy={pending}>
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="next" value={next} />
      <div className="field">
        <label htmlFor="login-code" className="field__label">
          로그인 코드 (6자리 숫자)
        </label>
        <input
          ref={inputRef}
          id="login-code"
          name="code"
          type="text"
          className={`input ${styles.code}`}
          // React resets the form after an action; the echoed digits come back as
          // the default, so a wrong code stays visible (and selected) to fix.
          defaultValue={state.code ?? ""}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={12}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "login-code-error login-sent-message" : "login-sent-message"}
        />
      </div>
      {error && (
        <p id="login-code-error" className={styles.error} role="alert">
          <AlertCircle aria-hidden="true" size={16} /> {error}
        </p>
      )}
      <div className={styles.row}>
        <button type="submit" className={`btn btn--accent ${styles.submit}`} disabled={pending}>
          {pending ? <Loader2 aria-hidden="true" size={16} className="spin" /> : <KeyRound aria-hidden="true" size={16} />}
          {pending ? "확인하는 중" : "로그인"}
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        {pending ? "코드를 확인하는 중이에요." : ""}
      </p>
    </form>
  );
}
