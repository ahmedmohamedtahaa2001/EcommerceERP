import { useId } from "react";

/**
 * SATURN brand mark: an emerald planet, a gold orbital ring that cuts
 * across its face, and a gold four-point star riding the ring.
 * Vector redraw of the master logo (public/brand/saturn-logo.png) so it
 * stays crisp from 16px favicons to the login hero.
 */
export function SaturnLogo({
  size = 32,
  className,
  title,
}: {
  size?: number;
  className?: string;
  /** When set, the mark is announced to screen readers; otherwise decorative. */
  title?: string;
}) {
  const id = useId().replace(/:/g, "");
  const body = `${id}-body`;
  const gap = `${id}-gap`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {/* Brand artwork: fixed Primary Green and Premium Gold primitives, the
          same in both themes (the logo never re-tints). Mask fills are not colours. */}
      <defs>
        <linearGradient id={body} x1="14" y1="10" x2="34" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="rgb(var(--c-primary-green-400))" />
          <stop offset="0.55" stopColor="rgb(var(--c-primary-green-500))" />
          <stop offset="1" stopColor="rgb(var(--c-primary-green-700))" />
        </linearGradient>
        {/* Carves the ring's path and the star out of the planet. */}
        <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
          <rect width="48" height="48" fill="#fff" />
          <path
            d="M45 24A21 7 0 0 1 3 24"
            transform="rotate(-20 24 24)"
            stroke="#000"
            strokeWidth="5.5"
            fill="none"
          />
          <circle cx="14.7" cy="33.5" r="6.5" fill="#000" />
        </mask>
      </defs>

      {/* back half of the ring, behind the planet */}
      <path
        d="M3 24A21 7 0 0 1 45 24"
        transform="rotate(-20 24 24)"
        stroke="rgb(var(--c-premium-gold-400))"
        strokeWidth="2.6"
        strokeLinecap="round"
      />

      <g mask={`url(#${gap})`}>
        <circle cx="24" cy="24" r="13.5" fill={`url(#${body})`} />
        <path
          d="M17.5 15.5a10.5 10.5 0 0 1 13-1.2"
          stroke="rgb(var(--c-primary-green-50))"
          strokeOpacity="0.75"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </g>

      {/* front half of the ring, over the planet */}
      <path
        d="M45 24A21 7 0 0 1 3 24"
        transform="rotate(-20 24 24)"
        stroke="rgb(var(--c-premium-gold-400))"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeDasharray="36 6 100"
      />

      {/* the star */}
      <path
        d="M14.7 28Q14.7 33.5 20.2 33.5Q14.7 33.5 14.7 39Q14.7 33.5 9.2 33.5Q14.7 33.5 14.7 28Z"
        fill="rgb(var(--c-premium-gold-300))"
        stroke="rgb(var(--c-premium-gold-400))"
        strokeWidth="0.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}
