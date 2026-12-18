import { useEffect, useState } from "react";
import { SparklesIcon } from "../../layout/icons";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { RECIPE_KEYS, getRecipeRuns, getRecipes, runRecipesNow, saveRecipes, type RecipeSettings } from "../../lib/api/recipes";
import { useT } from "../../lib/i18n";
import { formatRelative } from "../../lib/format";
import { Button, Card, EmptyState, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

const STATUS_TONE = { sent: "success", simulated: "warning", skipped: "neutral", failed: "alert" } as const;

/**
 * Automation recipes (Nexus comparison): one business event, one clear
 * action — no blank canvas. Turn a recipe on, edit its message, and see
 * what it did in the run inspector.
 */
export function RecipesPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const settings = useQuery({ queryKey: ["recipes"], queryFn: getRecipes });
  const runs = useQuery({ queryKey: ["recipe-runs"], queryFn: getRecipeRuns, refetchInterval: 30_000 });
  const [form, setForm] = useState<RecipeSettings | null>(null);
  useEffect(() => {
    if (settings.data && !form) setForm(settings.data);
  }, [settings.data, form]);
  const save = useMutation({
    mutationFn: () => saveRecipes(form!),
    onSuccess: (s) => {
      setForm(s);
      showToast("success", t("rc.saved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
  });
  const runNow = useMutation({
    mutationFn: runRecipesNow,
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["recipe-runs"] });
      showToast("success", t("rc.ran", { n: r.runs }));
    },
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
  });
  if (!form) return <Skeleton className="h-96" />;
  const lang = form.lang;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("rc.title")}
        description={t("rc.description")}
        actions={<Button variant="outlined" loading={runNow.isPending} onClick={() => runNow.mutate()}>{t("rc.runNow")}</Button>}
      />
      <Card className="flex flex-wrap items-center gap-3 p-4 text-body2">
        <label className="flex items-center gap-2">
          {t("rc.lang")}
          <select value={lang} onChange={(e) => setForm({ ...form, lang: e.target.value as "ar" | "en" })}
            className="h-9 rounded border border-ink-300 bg-surface px-2">
            <option value="ar">العربية</option>
            <option value="en">English</option>
          </select>
        </label>
        <span className="text-ink-500" dir="ltr">{t("rc.placeholders")}</span>
        <Link to="/connections" className="text-primary underline">{t("rc.channels")}</Link>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        {RECIPE_KEYS.map((key) => {
          const r = form.recipes[key];
          return (
            <Card key={key} className={`space-y-2 p-4 ${r.enabled ? "border border-success" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ai-light text-ai ring-1 ring-inset ring-ai-border"><SparklesIcon size={16} /></span>
                  <div>
                    <h2 className="font-semibold">{t(`rc.${key}.title`)}</h2>
                    <p className="text-caption text-ink-600">{t(`rc.${key}.when`)}</p>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-body2">
                  <input type="checkbox" checked={r.enabled}
                    onChange={(e) => setForm({ ...form, recipes: { ...form.recipes, [key]: { ...r, enabled: e.target.checked } } })} />
                  {r.enabled ? t("rc.on") : t("rc.off")}
                </label>
              </div>
              <textarea rows={3} dir={lang === "ar" ? "rtl" : "ltr"} value={r[lang]} aria-label={t(`rc.${key}.title`)}
                onChange={(e) => setForm({ ...form, recipes: { ...form.recipes, [key]: { ...r, [lang]: e.target.value } } })}
                className="w-full rounded border border-ink-300 bg-surface p-2 text-body2" />
            </Card>
          );
        })}
      </div>
      <Button loading={save.isPending} onClick={() => save.mutate()}>{t("rc.save")}</Button>

      <Card className="p-0">
        <h2 className="p-3 font-semibold">{t("rc.inspector")}</h2>
        {runs.isError && runs.data === undefined ? (
<ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
) : runs.isLoading ? (
          <Skeleton className="m-4 h-32" />
        ) : (runs.data?.runs ?? []).length === 0 ? (
          <EmptyState title={t("rc.noRuns")} />
        ) : (
          <Table ariaLabel={t("rc.inspector")}>
            <THead>
              <TR><TH>{t("rc.col.when")}</TH><TH>{t("rc.col.recipe")}</TH><TH>{t("rc.col.order")}</TH><TH>{t("rc.col.status")}</TH><TH>{t("rc.col.detail")}</TH></TR>
            </THead>
            <tbody>
              {runs.data!.runs.map((r) => (
                <TR key={r.id}>
                  <TD>{formatRelative(r.createdAt)}</TD>
                  <TD>{t(`rc.${r.recipe}.title`)}</TD>
                  <TD>{r.orderId ? <Link className="font-mono text-primary" to={`/orders/${r.orderId}`}>{r.orderNumber}</Link> : "—"}</TD>
                  <TD>
                    <Tag tone={STATUS_TONE[r.status]}>{t(`rc.status.${r.status}`)}</Tag>
                    {r.channel ? <span className="ms-1 text-caption text-ink-500">{r.channel}</span> : null}
                  </TD>
                  <TD className="max-w-md truncate text-caption text-ink-600" title={r.detail ?? ""}>{r.detail}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
