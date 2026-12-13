"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { ToastRegion } from "./app-context";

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
      {open && <ToastRegion />}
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
  const onKey = (e: KeyboardEvent, i: number) => {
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

/**
 * Text for an aria-live region: `text` once it has stopped changing for
 * `delay` ms, instead of on every keystroke or slider step. Empty until `text`
 * first changes: the same words are already on the page when it loads, and a
 * hidden copy would make screen readers (and text copied from the page) read
 * them twice.
 */
export function useSettled(text: string, delay = 500): string {
  const initial = useRef<string | null>(text);
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (initial.current !== null && text === initial.current) return;
    initial.current = null;
    const t = window.setTimeout(() => setSettled(text), delay);
    return () => window.clearTimeout(t);
  }, [text, delay]);
  return settled;
}
