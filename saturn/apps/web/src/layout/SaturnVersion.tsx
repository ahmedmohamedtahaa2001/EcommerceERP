/** The product generation shown under the SATURN wordmark. */
export const SATURN_VERSION = "v1.0";

/** A small, thin version tag that sits under the logo's wordmark. */
export function SaturnVersion({ className = "" }: { className?: string }) {
  return (
    <span
      dir="ltr"
      aria-label={`version ${SATURN_VERSION.slice(1)}`}
      className={`text-[0.6875rem] font-extralight leading-none tracking-[0.2em] opacity-80 ${className}`}
    >
      {SATURN_VERSION}
    </span>
  );
}
