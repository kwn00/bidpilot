"use client";

import { useActionState, useEffect, useRef, useState, type RefObject } from "react";
import { AlertCircle, Loader2, Mail, MailCheck } from "lucide-react";
import { requestMagicLink, type LoginState } from "./actions";
import styles from "./login.module.css";

// The magic-link form. Works without JavaScript (a plain form post to the
// server action); with it, shows the pending state and moves focus to the
// result: the "보냈어요" panel, or the email field with its error.

/** `inviteOnly`: BIDPILOT_SIGNUPS=closed, so only addresses with an account get a link. */
export function LoginForm({ next, initialError, inviteOnly = false }: { next: string; initialError?: string; inviteOnly?: boolean }) {
  const initial: LoginState = initialError
    ? { status: "error", email: "", error: initialError }
    : { status: "idle", email: "" };
  const [state, formAction, pending] = useActionState(requestMagicLink, initial);
  // "다른 주소로 보내기" goes back to the form for the result it was pressed on;
  // the next result shows again on its own.
  const [reopened, setReopened] = useState<LoginState | null>(null);
  const shown: LoginState = reopened === state ? { status: "idle", email: state.email } : state;

  const inputRef = useRef<HTMLInputElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);
  useFocusOnResult(state, sentRef, inputRef);

  if (shown.status === "sent") {
    return (
      <section className={`${styles.card} ${styles.sent}`} aria-labelledby="login-sent-title">
        <h2 id="login-sent-title" className={styles.sentTitle} tabIndex={-1} ref={sentRef}>
          <MailCheck aria-hidden="true" size={22} /> 메일을 보냈어요
        </h2>
        <p role="status">
          {inviteOnly ? (
            <>
              <span className={styles.address}>{shown.email}</span> 주소가 초대받은 주소라면 로그인 링크를 보냈어요. 메일의 링크를 누르면 바로
              로그인돼요.
            </>
          ) : (
            <>
              <span className={styles.address}>{shown.email}</span> 주소로 로그인 링크를 보냈어요. 메일의 링크를 누르면 바로 로그인돼요.
            </>
          )}
        </p>
        <ul className={styles.notes}>
          <li>링크는 이 브라우저에서 열어 주세요. 다른 기기나 브라우저에서 열면 로그인되지 않을 수 있어요.</li>
          <li>링크는 한 번만 쓸 수 있고, 보낸 뒤 1시간이 지나면 만료돼요.</li>
          {inviteOnly ? (
            <>
              {/* The action answers "sent" to a too-early resend as well (actions.ts), so say what that means. */}
              <li>같은 주소로 1분 안에 다시 요청하면 새 메일이 가지 않아요. 앞서 받은 메일의 링크를 쓰거나 잠시 뒤 다시 요청해 주세요.</li>
              <li>몇 분이 지나도 메일이 없으면 스팸함을 확인해 주세요. 그래도 없다면 아직 초대받지 않은 주소일 수 있으니 관리자에게 초대를 요청해 주세요.</li>
            </>
          ) : (
            <li>몇 분이 지나도 메일이 없으면 스팸함을 확인해 주세요.</li>
          )}
        </ul>
        <button
          type="button"
          className={`link-btn ${styles.again}`}
          onClick={() => {
            setReopened(state);
            window.requestAnimationFrame(() => inputRef.current?.focus());
          }}
        >
          다른 주소로 보내거나 다시 받기
        </button>
      </section>
    );
  }

  const error = shown.status === "error" ? shown.error : null;

  return (
    <form action={formAction} className={styles.card} noValidate aria-busy={pending}>
      <input type="hidden" name="next" value={next} />
      <div className="field">
        <label htmlFor="login-email" className="field__label">
          업무용 이메일
        </label>
        <input
          ref={inputRef}
          id="login-email"
          name="email"
          type="email"
          className="input"
          // Key on the last result so a resend or an error restores what was typed.
          key={`${shown.status}:${shown.email}`}
          defaultValue={shown.email}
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
            ? "초대받은 이메일 주소로만 로그인할 수 있습니다. 이 주소로 로그인 링크를 보내며, 비밀번호는 필요하지 않습니다."
            : "이 주소로 로그인 링크를 보냅니다. 비밀번호는 필요하지 않습니다."}
        </p>
      </div>
      {error && (
        <p id="login-email-error" className={styles.error} role="alert">
          <AlertCircle aria-hidden="true" size={16} /> {error}
        </p>
      )}
      <div className={styles.row}>
        <button type="submit" className={`btn btn--accent ${styles.submit}`} disabled={pending}>
          {pending ? (
            <Loader2 aria-hidden="true" size={16} className="spin" />
          ) : (
            <Mail aria-hidden="true" size={16} />
          )}
          {pending ? "보내는 중" : "로그인 링크 받기"}
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        {pending ? "로그인 메일을 보내는 중이에요." : ""}
      </p>
    </form>
  );
}

/**
 * After each new result, move focus to it: the "보냈어요" heading, or the
 * email field (which is described by its error). Not on page load: a
 * link-error message from the callback is announced by role="alert" instead.
 */
function useFocusOnResult(
  state: LoginState,
  sentRef: RefObject<HTMLHeadingElement | null>,
  inputRef: RefObject<HTMLInputElement | null>,
) {
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    if (state.status === "sent") sentRef.current?.focus();
    else if (state.status === "error") inputRef.current?.focus();
  }, [state, sentRef, inputRef]);
}
