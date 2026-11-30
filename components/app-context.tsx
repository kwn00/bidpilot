"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { DataMode } from "@/lib/data/source";
import { shortDate, timeOfDay } from "@/lib/domain/format";

// Request-level facts the server decided once (in app/layout.tsx), shared with
// every client component: where the data comes from, and which optional
// services are configured. Values only; no secrets ever pass through here.

export interface AppInfo {
  mode: DataMode;
  /** When the collector last finished (ISO), live mode only. */
  collectedAt: string | null;
  /** Supabase Auth is configured, so /login can work. */
  authAvailable: boolean;
  /** The server has a Claude API key, so /api/ai/* can answer. */
  aiConfigured: boolean;
  /** The signed-in viewer's email, or null for a visitor. */
  email: string | null;
}

const AppInfoContext = createContext<AppInfo | null>(null);

export function AppInfoProvider({ value, children }: { value: AppInfo; children: ReactNode }) {
  return <AppInfoContext.Provider value={value}>{children}</AppInfoContext.Provider>;
}

export function useAppInfo(): AppInfo {
  const v = useContext(AppInfoContext);
  if (!v) throw new Error("useAppInfo must be used inside <AppInfoProvider>");
  return v;
}

/** 11.30(월) 14:05 (KST) */
export function collectedLabel(iso: string): string {
  return `${shortDate(iso)} ${timeOfDay(iso)}`;
}

/**
 * "가상 데이터" in demo mode; "실데이터 · 마지막 수집 …" in live mode.
 * `origin` labels one record by where it came from instead of the page's mode.
 */
export function ModeBadge({ origin }: { origin?: DataMode }) {
  const { mode, collectedAt } = useAppInfo();
  if ((origin ?? mode) === "demo") return <span className="demo-badge">가상 데이터</span>;
  return (
    <span className="live-badge">
      <span className="live-badge__dot" aria-hidden="true" />
      실데이터
      {collectedAt && (
        <>
          {" · 마지막 수집 "}
          <time dateTime={collectedAt}>{collectedLabel(collectedAt)}</time>
        </>
      )}
    </span>
  );
}

// ---- toasts --------------------------------------------------------------------

type Notify = (message: string) => void;
type ToastMessage = { id: number; text: string } | null;

const ToastContext = createContext<Notify | null>(null);
const ToastMessageContext = createContext<ToastMessage>(null);

/** One polite live region for the whole app; a new message replaces the old one. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastMessage>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  const notify = useCallback<Notify>((text) => {
    seq.current += 1;
    setToast({ id: seq.current, text });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <ToastContext.Provider value={notify}>
      <ToastMessageContext.Provider value={toast}>
        {children}
        <ToastRegion />
      </ToastMessageContext.Provider>
    </ToastContext.Provider>
  );
}

/**
 * The live region that shows the current toast. The provider renders one for
 * the page; an open modal <dialog> renders its own, because everything outside
 * a modal dialog is inert (not announced) and sits under the backdrop.
 */
export function ToastRegion() {
  const toast = useContext(ToastMessageContext);
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {toast && (
        <div key={toast.id} className="toast">
          {toast.text}
        </div>
      )}
    </div>
  );
}

export function useToast(): Notify {
  const v = useContext(ToastContext);
  if (!v) throw new Error("useToast must be used inside <ToastProvider>");
  return v;
}
