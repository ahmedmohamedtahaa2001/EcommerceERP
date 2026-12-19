/**
 * Click ripple: a soft circle grows from where a control was pressed. One
 * listener for the whole console; any element with `data-ripple` (and
 * `position: relative; overflow: hidden`) gets it. The circle takes the
 * control's text colour. Skipped under reduced motion and on disabled
 * controls; the span is decorative (aria-hidden) and removes itself.
 */
const LIFETIME_MS = 650;

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Size and position of a ripple that covers the whole control from the press point. */
export function rippleGeometry(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
): { size: number; left: number; top: number } {
  const dx = Math.max(x - rect.left, rect.left + rect.width - x);
  const dy = Math.max(y - rect.top, rect.top + rect.height - y);
  const size = Math.ceil(Math.hypot(dx, dy) * 2);
  return { size, left: x - rect.left - size / 2, top: y - rect.top - size / 2 };
}

export function spawnRipple(host: HTMLElement, x: number, y: number): HTMLSpanElement {
  const { size, left, top } = rippleGeometry(host.getBoundingClientRect(), x, y);
  const span = document.createElement("span");
  span.className = "ripple";
  span.setAttribute("aria-hidden", "true");
  span.style.width = span.style.height = `${size}px`;
  span.style.left = `${left}px`;
  span.style.top = `${top}px`;
  host.appendChild(span);
  const done = () => span.remove();
  span.addEventListener("animationend", done, { once: true });
  window.setTimeout(done, LIFETIME_MS);
  return span;
}

let installed = false;

export function installRipple(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || reducedMotion()) return;
      const host = (event.target as Element | null)?.closest?.<HTMLElement>("[data-ripple]");
      if (!host || host.matches(":disabled, [aria-disabled='true']")) return;
      spawnRipple(host, event.clientX, event.clientY);
    },
    { capture: true, passive: true },
  );
}
