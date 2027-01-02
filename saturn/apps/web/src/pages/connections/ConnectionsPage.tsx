import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createConnection,
  deleteConnection,
  listConnections,
  listProviders,
  testConnection,
  updateConnection,
  type Connection,
  type Provider,
} from "../../lib/api/connections";
import { refreshAfterConnectionChange } from "../../lib/api/whatsapp";
import { problemMessage } from "../../lib/api/problem-message";
import { useLocale, useT } from "../../lib/i18n";
import { formatNumber, formatRelative } from "../../lib/format";
import { ChannelImports } from "./ChannelImports";
import { TemplatesCard } from "./TemplatesCard";
import { WhatsAppCard } from "./WhatsAppCard";
import { Button, Card, ConfirmDialog, Modal, PageHeader, Skeleton, Tag, useToast } from "../../components/ui";

const CATEGORY_ORDER: Provider["category"][] = ["messaging", "email", "payments", "stores", "ai", "custom"];

/**
 * Credentials & API keys (owner only): connect providers, enter secrets,
 * test them, and copy webhook URLs. Secrets are encrypted on the server and
 * never shown again — only their last 4 characters.
 */
export function ConnectionsPage() {
  const t = useT();
  const { locale } = useLocale();
  const providers = useQuery({ queryKey: ["providers"], queryFn: listProviders, staleTime: Infinity });
  const connections = useQuery({ queryKey: ["connections"], queryFn: listConnections });
  const [editing, setEditing] = useState<{ provider: Provider; connection: Connection | null } | null>(null);

  if (providers.isLoading || connections.isLoading) return <Skeleton className="h-96" />;
  const list = providers.data?.providers ?? [];
  const conns = connections.data?.connections ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title={t("conn.title")} description={t("conn.description")} />

      {providers.data && !providers.data.vaultConfigured ? (
        <Card className="border border-warning bg-warning/10 p-4 text-body2">
          <strong>{t("conn.noKey.title")}</strong> {t("conn.noKey.body")}{" "}
          <code dir="ltr" className="rounded bg-ink-100 px-1">openssl rand -base64 32</code>
        </Card>
      ) : null}

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-body2">
        <span>{t("conn.builtin")}</span>
        <Link className="text-primary underline" to="/integrations">
          {t("conn.builtinLink")}
        </Link>
      </Card>

      <WhatsAppCard />

      {CATEGORY_ORDER.map((cat) => {
        const items = list.filter((p) => p.category === cat);
        if (items.length === 0) return null;
        return (
          <section key={cat} aria-label={t(`conn.cat.${cat}`)}>
            <h2 className="mb-3 text-heading6 font-semibold text-ink-900">{t(`conn.cat.${cat}`)}</h2>
            <div className="grid gap-4 md:grid-cols-2">
              {items.map((p) => {
                const mine = conns.filter((c) => c.provider === p.id);
                return (
                  <Card key={p.id} className="flex flex-col gap-3 p-4">
                    <div>
                      <h3 className="font-semibold text-ink-900">{locale === "ar" ? p.name.ar : p.name.en}</h3>
                      <p className="text-body2 text-ink-600">{locale === "ar" ? p.description.ar : p.description.en}</p>
                    </div>
                    {mine.map((c) => (
                      <ConnectionRow key={c.id} provider={p} connection={c} onEdit={() => setEditing({ provider: p, connection: c })} />
                    ))}
                    <div className="flex items-center gap-3">
                      <Button
                        size="sm"
                        variant={mine.length ? "outlined" : "primary"}
                        disabled={!providers.data?.vaultConfigured}
                        onClick={() => setEditing({ provider: p, connection: null })}
                      >
                        {mine.length ? t("conn.addAnother") : t("conn.connect")}
                      </Button>
                      {p.docsUrl ? (
                        <a className="text-caption text-primary underline" href={p.docsUrl} target="_blank" rel="noreferrer">
                          {t("conn.docs")}
                        </a>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        );
      })}

      <TemplatesCard />

      <ChannelImports />

      {editing ? (
        <ConnectionForm provider={editing.provider} connection={editing.connection} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

const STATUS_TONE = { ok: "success", failed: "alert", untested: "neutral", saved: "info" } as const;

function ConnectionRow({ provider, connection: c, onEdit }: { provider: Provider; connection: Connection; onEdit: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const refresh = () => refreshAfterConnectionChange(qc);
  const test = useMutation({
    mutationFn: () => testConnection(c.id),
    onSuccess: (r) => {
      refresh();
      showToast(r.ok ? "success" : "error", r.detail);
    },
    onError: (e) => showToast("error", problemMessage(e, t("conn.error"))),
  });
  const toggle = useMutation({
    mutationFn: () => updateConnection(c.id, { active: !c.active }),
    onSuccess: refresh,
    onError: (e) => showToast("error", problemMessage(e, t("conn.error"))),
  });
  const remove = useMutation({
    mutationFn: () => deleteConnection(c.id),
    onSuccess: () => {
      refresh();
      showToast("success", t("conn.deleted"));
    },
  });
  const webhookUrl = c.webhookPath ? `${window.location.origin}${c.webhookPath}` : null;

  return (
    <div className="rounded border border-ink-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{c.label}</span>
          <Tag tone={STATUS_TONE[c.status]}>{t(`conn.status.${c.status}`)}</Tag>
          {!c.active ? <Tag tone="warning">{t("conn.paused")}</Tag> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {provider.testable ? (
            <Button size="sm" variant="outlined" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? t("conn.testing") : t("conn.test")}
            </Button>
          ) : null}
          <Button size="sm" variant="outlined" onClick={onEdit}>{t("conn.edit")}</Button>
          <Button size="sm" variant="ghost" onClick={() => toggle.mutate()}>
            {c.active ? t("conn.pause") : t("conn.resume")}
          </Button>
          <Button size="sm" variant="text" onClick={() => setConfirmDelete(true)}>{t("conn.delete")}</Button>
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-caption text-ink-600">
        {Object.entries(c.secrets).map(([k, v]) => (
          <div key={k} className="flex gap-1">
            <dt>{fieldLabel(provider, k)}:</dt>
            <dd dir="ltr" className="font-mono">{v.set ? v.hint : t("conn.notSet")}</dd>
          </div>
        ))}
      </dl>
      {c.lastError ? <p className="mt-2 text-caption text-alert">{c.lastError}</p> : null}
      {c.lastTestedAt ? (
        <p className="mt-1 text-caption text-ink-500">{t("conn.lastTested", { when: formatRelative(c.lastTestedAt) })}</p>
      ) : null}
      {webhookUrl ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-caption">
          <span className="text-ink-600">{t("conn.webhook")}</span>
          <code dir="ltr" className="break-all rounded bg-ink-100 px-1">{webhookUrl}</code>
          <Button
            size="sm"
            variant="text"
            onClick={() => {
              void navigator.clipboard?.writeText(webhookUrl);
              showToast("success", t("conn.copied"));
            }}
          >
            {t("conn.copy")}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        title={t("conn.deleteTitle")}
        body={t("conn.deleteBody")}
        confirmLabel={t("conn.delete")}
        onConfirm={() => {
          setConfirmDelete(false);
          remove.mutate();
        }}
        onClose={() => setConfirmDelete(false)}
      />
    </div>
  );
}

function fieldLabel(p: Provider, key: string): string {
  const f = p.fields.find((x) => x.key === key);
  const lang = document.documentElement.lang === "en" ? "en" : "ar";
  return f ? f.label[lang] : key;
}

function ConnectionForm({ provider, connection, onClose }: { provider: Provider; connection: Connection | null; onClose: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [label, setLabel] = useState(connection?.label ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(provider.fields.filter((f) => !f.secret).map((f) => [f.key, connection?.config[f.key] ?? f.default ?? ""])),
  );
  const tooShort = (f: Provider["fields"][number]) => {
    const length = (values[f.key] ?? "").trim().length;
    return f.minLength !== undefined && length > 0 && length < f.minLength;
  };
  const invalid = provider.fields.some(tooShort);
  const save = useMutation({
    mutationFn: () => {
      const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
      return connection
        ? updateConnection(connection.id, { label: label || "default", values: clean })
        : createConnection({ provider: provider.id, ...(label ? { label } : {}), values: clean });
    },
    onSuccess: () => {
      refreshAfterConnectionChange(qc);
      showToast("success", t("conn.saved"));
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("conn.error"))),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={`${connection ? t("conn.edit") : t("conn.connect")}: ${locale === "ar" ? provider.name.ar : provider.name.en}`}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>{t("conn.cancel")}</Button>
          <Button disabled={save.isPending || invalid} onClick={() => save.mutate()}>
            {save.isPending ? t("conn.saving") : t("conn.save")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) save.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-body2">
          {t("conn.label")}
          <input value={label} placeholder="default" onChange={(e) => setLabel(e.target.value)}
            className="h-10 rounded border border-ink-300 bg-surface px-3" />
        </label>
        {provider.fields.map((f) => {
          const name = locale === "ar" ? f.label.ar : f.label.en;
          const stored = f.secret ? connection?.secrets[f.key] : undefined;
          const placeholder = f.secret
            ? stored?.set
              ? t("conn.keepSecret", { hint: stored.hint ?? "" })
              : f.generate
                ? t("conn.generated")
                : (f.placeholder ?? "")
            : (f.placeholder ?? "");
          return (
            <label key={f.key} className="flex flex-col gap-1 text-body2">
              <span>
                {name}
                {f.required && !(f.secret && stored?.set) ? <span className="text-alert"> *</span> : null}
              </span>
              {f.kind === "select" && f.options ? (
                <select value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  className="h-10 rounded border border-ink-300 bg-surface px-3">
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  dir="ltr"
                  type={f.secret ? "password" : f.kind === "number" ? "number" : "text"}
                  inputMode={f.kind === "url" ? "url" : undefined}
                  aria-invalid={tooShort(f) || undefined}
                  autoComplete={f.secret ? "new-password" : "off"}
                  placeholder={placeholder}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  className="h-10 rounded border border-ink-300 bg-surface px-3 font-mono"
                />
              )}
              {tooShort(f) ? <span className="text-caption text-alert">{t("conn.tooShort", { n: formatNumber(f.minLength!) })}</span> : null}
              {f.help ? <span className="text-caption text-ink-500">{locale === "ar" ? f.help.ar : f.help.en}</span> : null}
            </label>
          );
        })}
        <p className="text-caption text-ink-500">{t("conn.encryptedNote")}</p>
      </form>
    </Modal>
  );
}
