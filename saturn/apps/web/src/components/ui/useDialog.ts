import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** Open dialogs, so nested ones only release the background when the last closes. */
let openDialogs = 0;

/**
 * Makes the app behind open dialogs inert (no focus, clicks or screen-reader
 * browsing). Dialogs and toasts portal into `document.body`, outside `#root`.
 * Set as an attribute because React 18 does not know the `inert` prop.
 */
function setBackgroundInert(inert: boolean): void {
  const root = document.getElementById("root");
  if (root === null) return;
  if (inert) root.setAttribute("inert", "");
  else root.removeAttribute("inert");
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared behaviour of Modal and Drawer while open:
 * - focus moves to the close button once, when the dialog opens (never again
 *   on re-renders, so typing in a field is not interrupted);
 * - Esc closes; Tab and Shift+Tab stay inside the dialog;
 * - the page behind does not scroll;
 * - on close, focus returns to the element that opened the dialog.
 *
 * `onClose` is read through a ref, so parents may pass an inline function.
 */
export function useDialog(
  open: boolean,
  onClose: () => void,
  panelRef: RefObject<HTMLElement | null>,
  initialFocusRef: RefObject<HTMLElement | null>,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openDialogs += 1;
    setBackgroundInert(true);
    initialFocusRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panelRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panelRef.current.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      openDialogs -= 1;
      // Release the background before restoring focus: inert elements can't take focus.
      if (openDialogs === 0) setBackgroundInert(false);
      if (opener?.isConnected) opener.focus();
    };
  }, [open, panelRef, initialFocusRef]);
}
