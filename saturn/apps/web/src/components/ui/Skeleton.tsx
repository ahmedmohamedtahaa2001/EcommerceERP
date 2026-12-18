export interface SkeletonProps {
  className?: string;
}

/**
 * Loading placeholder: a stone block with a slow light sweep (still under
 * reduced motion). Compose with sizing utilities.
 */
export function Skeleton({ className = "h-4 w-full" }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      data-skeleton=""
      className={`animate-shimmer rounded-md bg-[linear-gradient(90deg,rgb(var(--color-ink-100))_0%,rgb(var(--color-ink-200)/0.9)_40%,rgb(var(--color-ink-100))_80%)] bg-[length:200%_100%] ${className}`}
    />
  );
}
