import { useEffect, useId, useRef, type ReactNode } from "react";
import { Check, CircleHelp, X } from "lucide-react";
import type { CheckStatus, Verdict } from "../engine/types";
import { VERDICT_LABEL } from "../engine/match";
import { dDayLabel, daysUntil } from "../engine/format";

export function VerdictChip({ verdict, size = "md" }: { verdict: Verdict; size?: "sm" | "md" }) {
  const Icon = verdict === "go" ? Check : verdict === "check" ? CircleHelp : X;
  return (
    <span className={`chip chip--${verdict} chip--${size}`}>
      <Icon aria-hidden="true" size={size === "sm" ? 13 : 15} strokeWidth={2.4} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

export function StatusIcon({ status }: { status: CheckStatus }) {
  const Icon = status === "pass" ? Check : status === "fail" ? X : CircleHelp;
  const label = status === "pass" ? "충족" : status === "fail" ? "미충족" : "확인필요";
  return (
    <span className={`status-icon status-icon--${status}`} role="img" aria-label={label}>
      <Icon aria-hidden="true" size={14} strokeWidth={2.6} />
    </span>
  );
}

/**
 * The verdict as an ink seal, the way a reviewed document is stamped.
 * Animated once on mount (skipped under reduced motion).
 */
export function VerdictStamp({ verdict, caption }: { verdict: Verdict; caption?: string }) {
  const filterId = useId().replace(/:/g, "");
  const label = VERDICT_LABEL[verdict];
  return (
    <div className={`stamp stamp--${verdict}`} role="img" aria-label={`판정: ${label}`}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <defs>
          <filter id={`ink-${filterId}`} x="-10%" y="-10%" width="120%" height="120%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="noise" />
            <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.4 1.1" result="mask" />
            <feComposite in="SourceGraphic" in2="mask" operator="in" />
          </filter>
        </defs>
        <g filter={`url(#ink-${filterId})`} fill="none" stroke="currentColor">
          <circle cx="80" cy="80" r="72" strokeWidth="5" />
          <circle cx="80" cy="80" r="62" strokeWidth="1.6" />
          <text x="80" y="88" textAnchor="middle" className="stamp__text" fill="currentColor" stroke="none">
            {label}
          </text>
          <text x="80" y="118" textAnchor="middle" className="stamp__sub" fill="currentColor" stroke="none">
            {caption ?? "입찰파일럿 검토"}
          </text>
          <text x="80" y="54" textAnchor="middle" className="stamp__sub" fill="currentColor" stroke="none">
            자격 판정
          </text>
        </g>
      </svg>
    </div>
  );
}

export function ScoreRing({ value, label = "적합도" }: { value: number; label?: string }) {
  const r = 19;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" role="img" aria-label={`${label} ${value}점`}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r={r} className="ring__track" />
        <circle
          cx="24"
          cy="24"
          r={r}
          className="ring__value"
          strokeDasharray={`${(value / 100) * c} ${c}`}
          transform="rotate(-90 24 24)"
        />
      </svg>
      <span className="ring__num">{value}</span>
    </div>
  );
}

export function DDay({ date }: { date: Date }) {
  const n = daysUntil(date);
  const tone = n <= 2 ? "hot" : n <= 5 ? "warm" : "calm";
  return <span className={`dday dday--${tone}`}>{dDayLabel(date)}</span>;
}

export function Section({
  title,
  eyebrow,
  action,
  children,
  id,
}: {
  title: string;
  eyebrow?: string;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  const hid = useId();
  return (
    <section className="section" aria-labelledby={hid} id={id}>
      <header className="section__head">
        <div>
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h2 id={hid} className="section__title">
            {title}
          </h2>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Accessible modal dialog using the native <dialog> element. */
export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const hid = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`modal${wide ? " modal--wide" : ""}`}
      aria-labelledby={hid}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="modal__inner">
        <header className="modal__head">
          <h2 id={hid} className="modal__title">
            {title}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X aria-hidden="true" size={20} />
          </button>
        </header>
        <div className="modal__body">{children}</div>
      </div>
    </dialog>
  );
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: ReactNode; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % options.length;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i - 1 + options.length) % options.length;
    if (next >= 0) {
      e.preventDefault();
      onChange(options[next].value);
      groupRef.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
    }
  };
  return (
    <div className="seg" role="radiogroup" aria-label={label} ref={groupRef}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className={`seg__btn${on ? " is-on" : ""}`}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span>{o.label}</span>
            {o.count !== undefined && <span className="seg__count">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function DemoBadge() {
  return <span className="demo-badge">가상 데이터</span>;
}
