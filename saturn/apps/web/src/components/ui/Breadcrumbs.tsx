import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";

export interface Crumb {
  label: string;
  to?: string | undefined;
}

export interface BreadcrumbsProps {
  items: readonly Crumb[];
  className?: string;
}

/** aria-labelled breadcrumb nav; separator flips with direction via RTL-safe SVG. */
export function Breadcrumbs({ items, className = "" }: BreadcrumbsProps) {
  const t = useT();
  return (
    <nav
      aria-label={t("nav.breadcrumb")}
      className={`text-small text-ink-600 ${className}`}
    >
      <ol className="flex flex-wrap items-center gap-1">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li
              key={`${item.label}-${index}`}
              className="flex items-center gap-1"
            >
              {item.to !== undefined && !isLast ? (
                <Link to={item.to} className="text-ink-600 transition-colors hover:text-ink-900 hover:underline">
                  {item.label}
                </Link>
              ) : (
                <span
                  aria-current={isLast ? "page" : undefined}
                  className="font-medium text-ink-800"
                >
                  {item.label}
                </span>
              )}
              {isLast ? null : (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-ink-400 rtl:-scale-x-100"
                  aria-hidden="true"
                >
                  <path d="m9 18 6-6-6-6" />
                </svg>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Page-level header block used on every page (UI_PLAN §6). */
export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode | undefined;
  /** Small line above the title (today's date, the section). */
  eyebrow?: ReactNode | undefined;
  /** A line of badges or facts under the title (status, dates, owner). */
  meta?: ReactNode | undefined;
  actions?: ReactNode | undefined;
  className?: string;
}

/**
 * Title on the inline start, the page's actions on the inline end; one
 * primary action at most. Wraps under the title on narrow screens.
 */
export function PageHeader({
  title,
  description,
  eyebrow,
  meta,
  actions,
  className = "",
}: PageHeaderProps) {
  return (
    <header
      className={`flex flex-wrap items-end justify-between gap-x-6 gap-y-3 ${className}`}
    >
      <div className="min-w-0">
        {eyebrow !== undefined ? (
          <p className="mb-1.5 text-small font-medium text-ink-500">{eyebrow}</p>
        ) : null}
        <h1 className="text-heading5 font-semibold tracking-[-0.025em] text-ink-900 md:text-heading4 rtl:tracking-normal">{title}</h1>
        {description !== undefined ? (
          <p className="mt-1.5 max-w-2xl text-body2 text-ink-600">
            {description}
          </p>
        ) : null}
        {meta !== undefined ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-body2 text-ink-600">{meta}</div>
        ) : null}
      </div>
      {actions !== undefined ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
