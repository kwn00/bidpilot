import Link from "next/link";
import { CloudOff, RotateCw } from "lucide-react";

// The screen for a page whose notices could not be read (Supabase briefly
// unreachable). It says plainly that nothing was lost, so a transient error
// never looks like an empty list or a deleted notice. A plain link reloads
// the page, so retrying works without JavaScript too.

export function LoadFailed({
  eyebrow,
  title,
  lede,
  retryHref,
  back,
}: {
  eyebrow: string;
  title: string;
  lede: string;
  retryHref: string;
  /** A second way out, e.g. back to 오늘 공고. */
  back?: { href: string; label: string };
}) {
  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          <CloudOff aria-hidden="true" size={14} /> {eyebrow}
        </p>
        <h1 className="page__title">{title}</h1>
        <p className="page__lede">{lede}</p>
        <div className="crash__actions">
          <a href={retryHref} className="btn btn--accent">
            <RotateCw aria-hidden="true" size={16} /> 다시 시도
          </a>
          {back && (
            <Link href={back.href} className="btn btn--ghost">
              {back.label}
            </Link>
          )}
        </div>
      </header>
    </div>
  );
}
