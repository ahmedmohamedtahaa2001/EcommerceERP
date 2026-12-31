import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { getDigestSettings, previewDigest, saveDigestSettings, sendDigestNow, type DigestSettings } from "../../lib/api/sales";
import { useT } from "../../lib/i18n";
import { Button, Card, ErrorState, Input, PageHeader, Skeleton, Tag, useToast } from "../../components/ui";

const split = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

/**
 * Morning report (Botopia comparison): yesterday's orders and money, what's
 * stuck now, and stalled work with who holds it — sent every morning to
 * Telegram, WhatsApp or email.
 */
export function MorningReportPage() {
  const t = useT();
  const { showToast } = useToast();
  const settings = useQuery({ queryKey: ["digest-settings"], queryFn: getDigestSettings });
  const [form, setForm] = useState<DigestSettings | null>(null);
  // The preview is the real message, in the report's language (not the
  // console's), and follows the language picker before saving.
  const reportLang = form?.lang ?? settings.data?.lang;
  const preview = useQuery({
    queryKey: ["digest-preview", reportLang],
    queryFn: () => previewDigest(reportLang),
    enabled: reportLang !== undefined,
  });
  const [emails, setEmails] = useState("");
  const [phones, setPhones] = useState("");
  useEffect(() => {
    if (settings.data && !form) {
      const { lastReport: _, ...stored } = settings.data;
      setForm(stored);
      setEmails(settings.data.emails.join("\n"));
      setPhones(settings.data.whatsappPhones.join("\n"));
    }
  }, [settings.data, form]);
  const save = useMutation({
    mutationFn: () => saveDigestSettings({ ...form!, emails: split(emails), whatsappPhones: split(phones) }),
    onSuccess: () => {
      showToast("success", t("mr.saved"));
      void preview.refetch();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mr.error"))),
  });
  const send = useMutation({
    mutationFn: sendDigestNow,
    onSuccess: (r) => {
      if (r.sent.length) showToast("success", t("mr.sentTo", { list: r.sent.join("، ") }));
      if (r.skipped.length) showToast("warning", t("mr.skipped", { list: r.skipped.join("، ") }));
      if (r.failed.length) showToast("error", t("mr.failed", { list: r.failed.join("، ") }));
      if (!r.sent.length && !r.skipped.length && !r.failed.length) showToast("warning", t("mr.noChannels"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("mr.error"))),
  });

  if (settings.isError && !settings.data) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!form) return <Skeleton className="h-80" />;
  return (
    <div className="space-y-6">
      <PageHeader title={t("mr.title")} description={t("mr.description")} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="space-y-4 p-4">
          <label className="flex items-center gap-2 text-body2 font-semibold">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            {t("mr.enabled")}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-body2">
              {t("mr.hour")}
              <select value={form.hour} onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}
                className="h-10 rounded border border-ink-300 bg-surface px-2">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-body2">
              {t("mr.lang")}
              <select value={form.lang} onChange={(e) => setForm({ ...form, lang: e.target.value as "ar" | "en" })}
                className="h-10 rounded border border-ink-300 bg-surface px-2">
                <option value="ar">العربية</option>
                <option value="en">English</option>
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-body2">
            <input type="checkbox" checked={form.telegram} onChange={(e) => setForm({ ...form, telegram: e.target.checked })} />
            {t("mr.telegram")}
          </label>
          <label className="flex flex-col gap-1 text-body2">
            {t("mr.emails")}
            <textarea dir="ltr" rows={2} value={emails} onChange={(e) => setEmails(e.target.value)}
              className="rounded border border-ink-300 bg-surface p-2 font-mono text-body2" placeholder="owner@store.com" />
          </label>
          <Input label={t("mr.phones")} hint={t("mr.whatsappHint")} dir="ltr" placeholder="+2010…, +2011…" value={phones} onChange={(e) => setPhones(e.target.value)} />
          <p className="text-caption text-ink-500">
            {t("mr.channelsHint")} <Link className="text-primary underline" to="/connections">{t("mr.connect")}</Link>
          </p>
          <div className="flex gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate()}>{t("mr.save")}</Button>
            <Button variant="outlined" loading={send.isPending} onClick={() => send.mutate()}>{t("mr.sendNow")}</Button>
          </div>
          {settings.data?.lastReport ? (
            <div className="border-t border-ink-200 pt-3">
              <h2 className="mb-1 text-body2 font-semibold">{t("mr.last", { day: settings.data.lastReport.day })}</h2>
              <ul className="space-y-1 text-caption">
                {Object.entries(settings.data.lastReport.channels).map(([name, c]) => (
                  <li key={name} className="flex flex-wrap items-center gap-2"><span dir="ltr">{name}</span><Tag tone={c.state === "sent" ? "success" : c.state === "failed" ? "alert" : c.state === "sending" ? "info" : "warning"}>{t(`mr.state.${c.state}`)}</Tag>{c.state === "failed" && c.error ? <span dir="auto" className="text-ink-600">{c.error}</span> : null}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("mr.preview")}</h2>
          {preview.isLoading ? <Skeleton className="h-60" /> : (
            <pre dir={reportLang === "ar" ? "rtl" : "ltr"} lang={reportLang} className="whitespace-pre-wrap rounded bg-ink-100 p-3 text-start font-sans text-body2 leading-relaxed">{preview.data?.text}</pre>
          )}
        </Card>
      </div>
    </div>
  );
}
