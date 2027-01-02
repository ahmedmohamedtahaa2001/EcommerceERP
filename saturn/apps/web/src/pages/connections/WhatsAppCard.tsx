import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import {
  WHATSAPP_STATUS_KEY, checkWhatsApp, chooseWhatsAppProvider, getWhatsAppQr, getWhatsAppStatus, startWhatsAppSession, stopWhatsAppSession, whatsappQrKey,
  type LiveState, type WhatsAppProvider, type WhatsAppProviderStatus, type WhatsAppStatus,
} from "../../lib/api/whatsapp";
import { formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, ConfirmDialog, ErrorState, HUE, Modal, Skeleton, Tag, useToast, type TagTone } from "../../components/ui";

type T = ReturnType<typeof useT>;

const TONE: Record<LiveState, TagTone> = {
  ready: "success", limited: "warning", connecting: "info", needs_login: "warning",
  stopped: "neutral", blocked: "alert", misconfigured: "alert", unreachable: "alert",
};
/** The phone is linked, or about to be: there is something to stop. */
const UP: readonly LiveState[] = ["ready", "limited", "connecting", "needs_login"];
const CAN_SEND: readonly LiveState[] = ["ready", "limited"];
const FACTS = ["quality", "limit", "version"];
const QR_EVERY_MS = 15_000;

/** Words for a code, or the general line for one this version does not know. */
const wordsFor = (t: T, family: string, code: string): string => {
  const key = `${family}.${code}`;
  const words = t(key);
  return words === key ? t(`${family}.other`) : words;
};
const nameOf = (t: T, id: WhatsAppProvider) => t(`wa.name.${id}`);
/** Who would carry messages with this choice; automatic takes the first connected one, Meta first. */
const carrierOf = (s: WhatsAppStatus, choice: WhatsAppProvider | null): WhatsAppProvider | null =>
  choice ?? s.providers.find((p) => p.connectionId !== null)?.id ?? null;

export function useWhatsAppStatus() {
  return useQuery({
    queryKey: WHATSAPP_STATUS_KEY,
    queryFn: getWhatsAppStatus,
    refetchInterval: (q) => (q.state.data?.providers.some((p) => p.live?.state === "connecting") ? 10_000 : 60_000),
  });
}

/** Who carries the WhatsApp messages, how each connection stands, and what to do about it. */
export function WhatsAppCard() {
  const t = useT();
  const q = useWhatsAppStatus();
  if (q.isLoading) return <Skeleton className="h-40" />;
  if (!q.data) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const s = q.data;
  const connected = s.providers.filter((p) => p.connectionId !== null);
  const carrier = s.providers.find((p) => p.id === s.active)?.live;
  const down = carrier != null && !CAN_SEND.includes(carrier.state);
  const counts = (["waiting", "failed", "uncertain"] as const).filter((k) => s.outbox[k] > 0);

  if (connected.length === 0 && s.choice === null) {
    return (
      <Card className="p-4">
        <h2 className="text-heading6 font-semibold text-ink-900">{t("wa.title")}</h2>
        <p className="text-body2 text-ink-600">{t("wa.none")}</p>
      </Card>
    );
  }
  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="text-heading6 font-semibold text-ink-900">{t("wa.title")}</h2>
        {s.active ? <p className={`text-body2 ${down ? "text-alert-dark" : "text-ink-700"}`}>{t(down ? "wa.activeDown" : "wa.active", { name: nameOf(t, s.active) })}</p>
          : <p role="alert" className="text-body2 text-alert-dark">{s.choice ? t("wa.choiceGone", { name: nameOf(t, s.choice) }) : t("wa.nobody")}</p>}
        {counts.length > 0 ? <p className="text-caption text-ink-600">{t("wa.outbox")} {counts.map((k) => t(`wa.outbox.${k}`, { n: formatNumber(s.outbox[k]) })).join(" · ")}</p> : null}
      </div>
      <Choice status={s} />
      <div className="grid gap-4 md:grid-cols-2">
        {s.providers.map((p) => <ProviderPanel key={p.id} provider={p} active={s.active === p.id} />)}
      </div>
    </Card>
  );
}

function Choice({ status: s }: { status: WhatsAppStatus }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  /** What was picked, until it is confirmed; undefined: nothing. */
  const [asking, setAsking] = useState<WhatsAppProvider | null | undefined>(undefined);
  const choose = useMutation({
    mutationFn: chooseWhatsAppProvider,
    onSuccess: (r) => {
      qc.setQueryData(WHATSAPP_STATUS_KEY, r);
      for (const key of ["message-templates", "conversations"]) void qc.invalidateQueries({ queryKey: [key] });
      showToast("success", r.active ? t("wa.active", { name: nameOf(t, r.active) }) : t("wa.nobody"));
    },
    onError: (e) => {
      showToast("error", problemMessage(e, t("conn.error")));
      void qc.invalidateQueries({ queryKey: ["whatsapp"] });
    },
    onSettled: () => setAsking(undefined),
  });
  const next = asking === undefined ? null : carrierOf(s, asking);
  const moves = next !== s.active;

  return (
    <fieldset>
      <legend className="mb-2 font-semibold text-ink-900">{t("wa.choice")}</legend>
      <div className="grid gap-2 md:grid-cols-3">
        {([null, ...s.providers.map((p) => p.id)] as (WhatsAppProvider | null)[]).map((id) => {
          const chosen = s.choice === id;
          const off = id !== null && s.providers.find((p) => p.id === id)?.connectionId === null;
          return (
            <label key={id ?? "auto"} className={`flex items-start gap-2 rounded-lg border p-3 transition-colors ${chosen ? `${HUE.teal.border} ${HUE.teal.tint}` : "border-ink-200"} ${off ? "cursor-not-allowed" : "cursor-pointer hover:border-ink-400"}`}>
              <input type="radio" name="whatsapp-provider" className="mt-1 h-4 w-4 shrink-0 accent-primary" checked={chosen} disabled={off || choose.isPending} onChange={() => setAsking(id)} />
              <span className="min-w-0">
                <span className={`block font-semibold ${off ? "text-ink-600" : "text-ink-900"}`}>{id ? nameOf(t, id) : t("wa.auto")}</span>
                <span className="block text-caption text-ink-600">{t(id === null ? "wa.auto.hint" : off ? "wa.notConnected" : `wa.hint.${id}`)}</span>
              </span>
            </label>
          );
        })}
      </div>
      <ConfirmDialog
        open={asking !== undefined}
        onClose={() => setAsking(undefined)}
        loading={choose.isPending}
        title={asking ? t("wa.confirm.title", { name: nameOf(t, asking) }) : t("wa.confirm.titleAuto")}
        confirmLabel={t("wa.confirm.do")}
        onConfirm={() => { if (asking !== undefined) choose.mutate(asking); }}
        body={
          <ul className="list-disc space-y-2 ps-5">
            {!moves ? <li>{t("wa.confirm.same")}</li> : s.active ? <li className="font-semibold text-ink-900">{t("wa.confirm.number")}</li> : null}
            {moves && s.active ? <li>{t("wa.confirm.onTheWay", { name: nameOf(t, s.active) })}</li> : null}
            <li>{t("wa.confirm.never")}</li>
            {asking === null ? <li>{t("wa.confirm.auto")}</li> : null}
            {moves && next ? <li>{t(`wa.confirm.${next}`)}</li> : null}
          </ul>
        }
      />
    </fieldset>
  );
}

function ProviderPanel({ provider: p, active }: { provider: WhatsAppProviderStatus; active: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [linking, setLinking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const live = p.live;
  const keep = (r: WhatsAppStatus) => {
    qc.setQueryData(WHATSAPP_STATUS_KEY, r);
    return r.providers.find((x) => x.id === p.id)?.live?.state ?? null;
  };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("conn.error")));
  const sayState = (state: LiveState | null) =>
    showToast(state && CAN_SEND.includes(state) ? "success" : "warning", state ? wordsFor(t, "wa.state", state) : t("wa.never"));

  const check = useMutation({ mutationFn: () => checkWhatsApp(p.id), onSuccess: (r) => sayState(keep(r)), onError });
  const start = useMutation({
    mutationFn: () => startWhatsAppSession(p.id),
    onSuccess: (r) => {
      const state = keep(r);
      showToast("success", t("wa.started"));
      void qc.invalidateQueries({ queryKey: whatsappQrKey(p.id) });
      if (state === "needs_login") setLinking(true);
    },
    onError,
  });
  const stop = useMutation({
    mutationFn: () => stopWhatsAppSession(p.id),
    onSuccess: (r) => { keep(r); showToast("success", t("wa.stopped")); },
    onError,
    onSettled: () => setStopping(false),
  });
  const linked = () => {
    setLinking(false);
    showToast("success", t("wa.linked"));
    // Asking for the code made the server look, so the new state is already there.
    void qc.invalidateQueries({ queryKey: ["whatsapp"] });
  };

  const connected = p.connectionId !== null;
  const up = live !== null && UP.includes(live.state);
  const busy = check.isPending || start.isPending || stop.isPending;
  const facts = FACTS.filter((k) => live?.facts[k]);

  return (
    <section aria-label={nameOf(t, p.id)} className="flex min-w-0 flex-col gap-3 rounded-lg border border-ink-200 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-ink-900">{nameOf(t, p.id)}</h3>
        {!connected ? <Tag>{t("wa.notConnected")}</Tag> : live ? <Tag tone={TONE[live.state] ?? "neutral"}>{wordsFor(t, "wa.state", live.state)}</Tag> : <Tag>{t("wa.never")}</Tag>}
        {active ? <Tag tone="primary">{t("wa.carries")}</Tag> : null}
      </div>

      {connected ? (
        <div className="space-y-2 text-body2 text-ink-700">
          {live?.identity ? <p className="font-medium text-ink-900"><bdi>{live.identity}</bdi></p> : null}
          <p>{live ? wordsFor(t, "wa.do", live.state) : t("wa.neverHint")}</p>
          {live && live.problems.length > 0 ? (
            <ul aria-label={t("wa.problems")} className="list-disc space-y-1 rounded-md bg-warning-light py-2 pe-3 ps-7 text-warning-dark">
              {[...new Set(live.problems.map((code) => wordsFor(t, "wa.problem", code)))].map((words) => <li key={words}>{words}</li>)}
            </ul>
          ) : null}
          {live?.detail ? <p className="break-anywhere text-caption text-ink-600">{t("wa.detail")} <bdi>{live.detail}</bdi></p> : null}
          {facts.length > 0 ? <p className="text-caption text-ink-600">{facts.map((k, i) => <span key={k}>{i > 0 ? " · " : ""}{t(`wa.fact.${k}`)} <bdi>{live!.facts[k]}</bdi></span>)}</p> : null}
          {live ? (
            <p className="text-caption text-ink-600">
              {t("wa.checked", { when: formatRelative(live.checkedAt) })}
              {CAN_SEND.includes(live.state) ? null : <> · {t("wa.since", { when: formatRelative(live.since) })}</>}
            </p>
          ) : null}
        </div>
      ) : null}

      <ul aria-label={t("wa.about")} className="space-y-1.5 text-body2 text-ink-700">
        {[
          { good: p.id === "whatsapp_cloud", words: t(`wa.about.${p.id}`) },
          { good: p.capabilities.freeWindowHours === null, words: p.capabilities.freeWindowHours === null ? t("wa.about.free") : t("wa.about.window", { n: formatNumber(p.capabilities.freeWindowHours) }) },
          { good: p.capabilities.choices, words: t(p.capabilities.choices ? "wa.about.choices" : "wa.about.noChoices") },
          { good: !p.capabilities.session, words: t(p.capabilities.session ? "wa.about.session" : "wa.about.noSession") },
        ].map(({ good, words }) => (
          <li key={words} className="flex gap-2">
            <svg aria-hidden="true" viewBox="0 0 20 20" className={`mt-1 h-4 w-4 shrink-0 ${good ? "text-success" : "text-warning-dark"}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={good ? "m4 10.5 4 4 8-9" : "M10 4v7M10 15.5v.01"} />
            </svg>
            <span>{words}</span>
          </li>
        ))}
      </ul>

      {connected ? (
        <div className="mt-auto flex flex-wrap gap-2 pt-1">
          {p.capabilities.session && !up ? <Button size="sm" loading={start.isPending} disabled={busy} onClick={() => start.mutate()}>{t("wa.start")}</Button> : null}
          {p.capabilities.session && up && !CAN_SEND.includes(live.state) ? <Button size="sm" disabled={busy} onClick={() => setLinking(true)}>{t("wa.link")}</Button> : null}
          <Button size="sm" variant="outlined" loading={check.isPending} disabled={busy} onClick={() => check.mutate()}>{t("wa.check")}</Button>
          {p.capabilities.session && up ? <Button size="sm" variant="danger-text" disabled={busy} onClick={() => setStopping(true)}>{t("wa.stop")}</Button> : null}
        </div>
      ) : null}

      {linking ? <LinkPhone provider={p.id} starting={start.isPending} onStart={() => start.mutate()} onLinked={linked} onClose={() => setLinking(false)} /> : null}
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} loading={stop.isPending} title={t("wa.stop.title")} confirmLabel={t("wa.stop")} onConfirm={() => stop.mutate()}
        body={<p>{t(active ? "wa.stop.active" : "wa.stop.idle")} {t("wa.stop.body")}</p>} />
    </section>
  );
}

/**
 * The code to scan. It opens the WhatsApp account to whoever has it, so it lives
 * only as long as this dialog: nothing stays in the query cache, and it is never logged.
 */
function LinkPhone({ provider, starting, onStart, onLinked, onClose }: { provider: WhatsAppProvider; starting: boolean; onStart: () => void; onLinked: () => void; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: whatsappQrKey(provider),
    queryFn: ({ signal }) => getWhatsAppQr(provider, signal),
    staleTime: 0,
    gcTime: 0,
    // No code yet: it usually comes within seconds.
    refetchInterval: (x) => (x.state.data?.state === "connecting" && !x.state.data.qr ? 4_000 : QR_EVERY_MS),
  });
  useEffect(() => () => qc.removeQueries({ queryKey: whatsappQrKey(provider) }), [qc, provider]);

  const state = q.data?.state;
  const done = state !== undefined && CAN_SEND.includes(state);
  const onLinkedRef = useRef(onLinked);
  onLinkedRef.current = onLinked;
  useEffect(() => { if (done) onLinkedRef.current(); }, [done]);

  // Into a picture goes nothing but a picture.
  const qr = q.data?.qr?.startsWith("data:image/png;base64,") ? q.data.qr : null;
  const waiting = state === undefined || state === "connecting" || state === "needs_login" || done;

  return (
    <Modal open onClose={onClose} title={t("wa.link")} footer={<Button variant="outlined" onClick={onClose}>{t("conn.cancel")}</Button>}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <div className="space-y-4">
          <div className="grid min-h-64 place-items-center">
            {/* White around the code in both themes, or phones cannot read it. */}
            {qr && !done ? <img src={qr} alt={t("wa.qr.alt")} width={256} height={256} className="h-64 w-64 rounded-md bg-white p-3" />
              : waiting ? <div role="status" className="text-center"><Skeleton className="mx-auto mb-3 h-48 w-48" /><p>{t("wa.qr.waiting")}</p></div>
              : (
                <div role="status" className="space-y-3 text-center">
                  <p>{wordsFor(t, "wa.do", state)}</p>
                  {state === "stopped" ? <Button size="sm" loading={starting} onClick={onStart}>{t("wa.start")}</Button> : null}
                </div>
              )}
          </div>
          <ol className="list-decimal space-y-1 ps-5">
            {[1, 2, 3].map((n) => <li key={n}>{t(`wa.qr.step${n}`)}</li>)}
          </ol>
          <p className="text-caption text-ink-600">{t("wa.qr.renews")}</p>
          <p className="rounded-md bg-warning-light px-3 py-2 text-warning-dark">{t("wa.qr.secret")}</p>
        </div>
      )}
    </Modal>
  );
}
