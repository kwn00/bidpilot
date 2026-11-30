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

export function StatusIcon({ status, decorative }: { status: CheckStatus; decorative?: boolean }) {
  const Icon = status === "pass" ? Check : status === "fail" ? X : CircleHelp;
  const label = status === "pass" ? "충족" : status === "fail" ? "미충족" : "확인필요";
  return (
    <span
      className={`status-icon status-icon--${status}`}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? true : undefined}
    >
      <Icon aria-hidden="true" size={14} strokeWidth={2.6} />
    </span>
  );
}

/**
 * The verdict as an ink seal, the way a reviewed document is stamped:
 * uneven ink coverage, a slightly rough edge, labels set on the ring.
 * Animated once on mount (skipped under reduced motion).
 */
export function VerdictStamp({ verdict }: { verdict: Verdict }) {
  const id = useId().replace(/:/g, "");
  const label = VERDICT_LABEL[verdict];
  return (
    <div className={`stamp stamp--${verdict}`} role="img" aria-label={`판정: ${label}`}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <defs>
          <filter id={`ink-${id}`} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="3" seed="3" result="blot" />
            <feColorMatrix in="blot" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.4 1.9" result="voids" />
            <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="1" seed="9" result="grain" />
            <feDisplacementMap in="SourceGraphic" in2="grain" scale="1.8" xChannelSelector="R" yChannelSelector="G" result="rough" />
            <feComposite in="rough" in2="voids" operator="in" />
          </filter>
          <path id={`${id}-top`} d="M 32 80 A 48 48 0 0 1 128 80" />
          <path id={`${id}-bottom`} d="M 26 80 A 54 54 0 0 0 134 80" />
        </defs>
        <g filter={`url(#ink-${id})`}>
          <circle cx="80" cy="80" r="73" fill="none" stroke="currentColor" strokeWidth="5.5" />
          <circle cx="80" cy="80" r="64" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <line x1="40" x2="120" y1="62" y2="62" stroke="currentColor" strokeWidth="1.4" />
          <line x1="40" x2="120" y1="98" y2="98" stroke="currentColor" strokeWidth="1.4" />
          <text x="80" y="90" textAnchor="middle" className="stamp__text" fill="currentColor">
            {label}
          </text>
          <text className="stamp__sub" fill="currentColor">
            <textPath href={`#${id}-top`} startOffset="50%" textAnchor="middle">
              자격 판정
            </textPath>
          </text>
          <text className="stamp__sub" fill="currentColor">
            <textPath href={`#${id}-bottom`} startOffset="50%" textAnchor="middle">
              입찰파일럿 검토
            </textPath>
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
