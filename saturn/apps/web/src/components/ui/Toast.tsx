import { createPortal } from "react-dom";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { useT } from "../../lib/i18n";

export type ToastVariant = "success" | "error" | "info" | "warning";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: number;
  variant: ToastVariant;
  message: string;
  action?: ToastAction | undefined;
}

export interface ToastApi {
  /**
   * `ambient`: a notice about something that happened elsewhere (a teammate's
   * change, a sync), not the answer to what this user just did.
   */
  showToast: (
    variant: ToastVariant,
    message: string,
    options?: { ambient?: boolean; action?: ToastAction },
  ) => void;
}

const ToastContext = createContext<ToastApi>({
  showToast: () => {
    // Replaced by ToastProvider.
  },
});

const VARIANT_CLASSES: Record<ToastVariant, string> = {
  success: "bg-success text-on-accent",
  error: "bg-alert text-on-accent",
  info: "bg-surface-inverse text-on-inverse",
  warning: "bg-warning text-ink-900",
};

const VARIANT_ICONS: Record<ToastVariant, string> = {
  success: "M20 6 9 17l-5-5",
  error: "M18 6 6 18M6 6l12 12",
  info: "M12 8h.01M12 12v5",
  warning: "M12 9v4M12 17h.01",
};

const AUTO_DISMISS_MS = 4000;
/** Errors stay longer: they usually need reading (and a reference to copy). */
const ERROR_DISMISS_MS = 8000;
const MAX_VISIBLE = 4;

let lastActionToastAt = 0;

/**
 * True when a screen showed a result toast (success, error or warning) at or
 * after `since`, so the automatic confirmation knows to stay quiet.
 */
export function resultToastShownSince(since: number): boolean {
  return lastActionToastAt >= since;
}

/** Toast notifications with auto-dismiss; renders a polite live region. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback((variant: ToastVariant, message: string, options?: { ambient?: boolean; action?: ToastAction }) => {
    if (!options?.ambient) lastActionToastAt = Date.now();
    const id = nextId.current;
    nextId.current += 1;
    setToasts((current) => {
      // The same message already on screen isn't repeated.
      if (current.some((toast) => toast.message === message && toast.variant === variant)) return current;
      return [...current, { id, variant, message, action: options?.action }].slice(-MAX_VISIBLE);
    });
    // Errors and undoable changes stay longer, so they can be read and acted on.
    window.setTimeout(() => dismiss(id), variant === "error" || options?.action ? ERROR_DISMISS_MS : AUTO_DISMISS_MS);
  }, [dismiss]);

  const api = useMemo<ToastApi>(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-4 z-50 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-col items-center gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              data-testid="toast"
              className={`pointer-events-auto flex items-center gap-2 rounded-pill px-4 py-2 text-body2 font-semibold shadow-md ${VARIANT_CLASSES[toast.variant]}`}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={VARIANT_ICONS[toast.variant]} />
              </svg>
              <span className="min-w-0 break-anywhere">{toast.message}</span>
              {toast.action ? (
                <button
                  type="button"
                  onClick={() => {
                    toast.action!.onClick();
                    dismiss(toast.id);
                  }}
                  className="ms-1 cursor-pointer rounded-pill bg-surface/20 px-2.5 py-0.5 text-caption font-bold underline-offset-2 transition-colors hover:bg-surface/30"
                >
                  {toast.action.label}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label={t("action.close")}
                className="-me-1 ms-1 cursor-pointer rounded-pill p-0.5 opacity-80 transition-opacity hover:opacity-100"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  return useContext(ToastContext);
}
