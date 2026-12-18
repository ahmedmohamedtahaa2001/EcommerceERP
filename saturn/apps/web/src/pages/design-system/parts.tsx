import type { ReactNode } from "react";

import { useLocale, useT } from "../../lib/i18n";

/** Pass / fail with an icon and a word: never colour alone. */
export function PassMark({ ok }: { ok: boolean | null }) {
  const t = useT();
  if (ok === null) return <span className="text-caption text-ink-500">{t("ds.na")}</span>;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap text-caption font-semibold ${ok ? "text-success-dark" : "text-alert-dark"}`}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
        {ok ? <path d="m5 13 4 4L19 7" /> : <path d="M18 6 6 18M6 6l12 12" />}
      </svg>
      {ok ? t("ds.pass") : t("ds.fail")}
    </span>
  );
}

/** A small colour chip with a hairline so pale shades stay visible on white. */
export function Chip({ hex, className = "" }: { hex: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 rounded-sm shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.12)] ${className}`}
      style={{ backgroundColor: hex }}
    />
  );
}

/** Code-like identifier (token name, variable, HEX); always left-to-right. */
export function Code({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <code dir="ltr" className={`bidi-isolate font-code text-[12px] text-ink-700 ${className}`}>
      {children}
    </code>
  );
}

/** Contrast ratios with two decimals, in the reader's digits. */
export function useRatio(): (ratio: number) => string {
  const { locale } = useLocale();
  const fmt = new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-EG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  // Isolated left-to-right so Arabic lines still read "6.61:1", not "1:6.61".
  return (ratio) => `\u2066${fmt.format(ratio)}:1\u2069`;
}

export function SectionAnchor({ id, children }: { id: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="col-span-12 min-w-0 scroll-mt-32">
      {children}
    </section>
  );
}
