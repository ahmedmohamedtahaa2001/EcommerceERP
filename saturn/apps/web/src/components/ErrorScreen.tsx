import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { isRouteErrorResponse, useNavigate, useRouteError } from "react-router-dom";

import { isChunkLoadError, makeReference, reportClientError } from "../lib/errors/report";
import { useT } from "../lib/i18n";
import { Button, useToast } from "./ui";

/**
 * What the user sees when a page breaks: a plain explanation, a reference
 * code to quote, and ways out (try again, reload, dashboard), plus
 * "Report this problem" with an optional note. A page that failed to
 * download after a deploy asks for a reload instead. The crash itself is
 * reported automatically, once.
 */
export function ErrorScreen({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const toast = useToast();
  const reference = useRef(makeReference()).current;
  const [reporting, setReporting] = useState(false);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const outdated = isChunkLoadError(error);
  const message = error instanceof Error ? error.message : String(error);

  useEffect(() => {
    if (outdated) return;
    void reportClientError({
      reference,
      kind: "crash",
      message,
      stack: error instanceof Error ? error.stack : undefined,
    });
  }, [reference, outdated, message, error]);

  const sendReport = async () => {
    const ok = await reportClientError({ reference: `${reference}-R`, kind: "report", message, note });
    setSent(ok);
    toast.showToast(ok ? "success" : "error", ok ? t("crash.reported") : t("crash.reportFailed"));
  };

  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-pill bg-alert-light text-alert" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
      </div>
      <h1 className="text-heading6 font-bold text-ink-900">{outdated ? t("crash.outdatedTitle") : t("crash.title")}</h1>
      <p className="text-body2 text-ink-600">{outdated ? t("crash.outdatedBody") : t("crash.body")}</p>
      {!outdated ? (
        <p className="text-caption text-ink-500">
          {t("crash.reference")}: <span dir="ltr" className="select-all font-mono font-semibold text-ink-800">{reference}</span>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {outdated ? (
          <Button onClick={() => window.location.reload()}>{t("crash.reload")}</Button>
        ) : (
          <>
            {onRetry ? <Button onClick={onRetry}>{t("action.retry")}</Button> : <Button onClick={() => window.location.reload()}>{t("crash.reload")}</Button>}
            <Button variant="outlined" onClick={() => navigate("/")}>{t("crash.dashboard")}</Button>
            {!reporting && !sent ? (
              <Button variant="ghost" onClick={() => setReporting(true)}>{t("crash.report")}</Button>
            ) : null}
          </>
        )}
      </div>
      {reporting && !sent ? (
        <div className="mt-3 flex w-full flex-col gap-2 text-start">
          <label htmlFor="crash-note" className="text-body2 font-semibold text-ink-800">{t("crash.noteLabel")}</label>
          <textarea
            id="crash-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            className="rounded-sm border border-ink-300 bg-surface p-2 text-body2"
            placeholder={t("crash.notePlaceholder")}
          />
          <Button onClick={() => void sendReport()}>{t("crash.send")}</Button>
        </div>
      ) : null}
    </div>
  );
}

/** Router-level error screen: a page failed to load or to draw. */
export function RouteErrorScreen() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return <ErrorScreen error={new Error("Not found")} />;
  }
  return <ErrorScreen error={error} />;
}

/**
 * Catches crashes outside the router's own handling (the shell, floating
 * button, dialogs). `resetKey` clears the error on navigation.
 */
export class ErrorBoundary extends Component<
  {
    children: ReactNode;
    resetKey?: string;
    /** For small widgets: on a crash, report it and show nothing. */
    silent?: boolean;
  },
  { error: unknown }
> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    // A visible crash is reported by ErrorScreen (with the reference shown);
    // a silent one is reported here.
    if (this.props.silent) {
      void reportClientError({
        reference: makeReference(),
        kind: "crash",
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }

  override componentDidUpdate(prev: { resetKey?: string }): void {
    if (this.state.error !== null && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error !== null) {
      if (this.props.silent) return null;
      return <ErrorScreen error={this.state.error} onRetry={() => this.setState({ error: null })} />;
    }
    return this.props.children;
  }
}
