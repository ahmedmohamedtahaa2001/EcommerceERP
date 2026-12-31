import { MAX_TAG_RULES, ruleProblem } from "@saturn/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Card, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, Select, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { deleteTagRule, listTagRules, saveTagRule, saveTagRuleSettings, tryTagRule, type TagRule } from "../../../lib/api/flows";
import { listOrderTags } from "../../../lib/api/order-tags";
import { problemMessage } from "../../../lib/api/problem-message";
import { formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { RuleEditor } from "./RuleEditor";
import { ruleText } from "./words";

type Form = Omit<TagRule, "id" | "tag">;

export function TagRulesTab({ canManage }: { canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const list = useQuery({ queryKey: ["tag-rules"], queryFn: listTagRules });
  const [editing, setEditing] = useState<TagRule | "new" | null>(null);
  const [deleting, setDeleting] = useState<TagRule | null>(null);
  const settle = { onError: (e: unknown) => showToast("error", problemMessage(e, t("fl.error"))), onSettled: () => void qc.invalidateQueries({ queryKey: ["tag-rules"] }) };
  const settings = useMutation({ mutationFn: saveTagRuleSettings, onSuccess: () => showToast("success", t("fl.saved")), ...settle });
  const toggle = useMutation({ mutationFn: (r: TagRule) => saveTagRule(r.id, { ...r, enabled: !r.enabled }), ...settle });
  const remove = useMutation({ mutationFn: (r: TagRule) => deleteTagRule(r.id), onSuccess: () => { setDeleting(null); showToast("success", t("fl.rules.deleted")); }, ...settle });
  if (list.isError && !list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Skeleton className="h-64" />;
  const { rules, settings: now } = list.data;
  return (
    <div className="space-y-4">
      <Card className="grid gap-4 p-4 md:grid-cols-2">
        <div className="max-w-sm">
          <Select label={t("fl.rules.mode")} value={now.mode} disabled={!canManage || settings.isPending} onChange={(e) => settings.mutate({ ...now, mode: e.target.value as "one" | "many" })}
            options={[{ value: "many", label: t("fl.rules.many") }, { value: "one", label: t("fl.rules.one") }]} />
        </div>
        <label className="flex items-start gap-2 text-body2">
          <input type="checkbox" className="mt-1" checked={now.removeUnmatched || now.mode === "one"} disabled={!canManage || settings.isPending || now.mode === "one"} onChange={(e) => settings.mutate({ ...now, removeUnmatched: e.target.checked })} />
          <span>{t("fl.rules.remove")}<span className="block text-caption text-ink-600">{t("fl.rules.removeHint")}</span></span>
        </label>
      </Card>
      <Card className="p-0">
        <div className="flex flex-wrap items-start justify-between gap-3 p-4">
          <p className="max-w-3xl text-body2 text-ink-600">{t("fl.rules.hint")}</p>
          {canManage ? <Button onClick={() => setEditing("new")}>{t("fl.rules.new")}</Button> : null}
        </div>
        {rules.length === 0 ? <EmptyState title={t("fl.rules.none")} /> : (
          <Table ariaLabel={t("fl.tab.tags")}>
            <THead><TR><TH>{t("fl.rules.name")}</TH><TH>{t("fl.rules.tag")}</TH><TH>{t("fl.rules.when")}</TH><TH>{t("fl.rules.priority")}</TH><TH>{t("fl.col.status")}</TH><TH /></TR></THead>
            <tbody>
              {rules.map((r) => (
                <TR key={r.id}>
                  <TD><span className="font-semibold" dir="auto">{r.name}</span></TD>
                  <TD><Tag tone="primary">{r.tag}</Tag></TD>
                  <TD className="max-w-md text-caption">{r.rules.map((x) => ruleText(x, t)).join(r.match === "any" ? ` ${t("fl.or")} ` : ` ${t("fl.and")} `)}</TD>
                  <TD>{formatNumber(r.priority)}</TD>
                  <TD><label className="flex items-center gap-2"><input type="checkbox" checked={r.enabled} disabled={!canManage || toggle.isPending} onChange={() => toggle.mutate(r)} />{t(r.enabled ? "fl.on" : "fl.off")}</label></TD>
                  <TD>{canManage ? <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => setEditing(r)}>{t("fl.edit")}</Button><Button size="sm" variant="danger-text" onClick={() => setDeleting(r)}>{t("fl.delete")}</Button></div> : null}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {editing ? <RuleDrawer rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog open={deleting !== null} onClose={() => setDeleting(null)} loading={remove.isPending} title={t("fl.rules.delete.title")} body={t("fl.rules.delete.body")} confirmLabel={t("fl.delete")} onConfirm={() => { if (deleting) remove.mutate(deleting); }} />
    </div>
  );
}

function RuleDrawer({ rule, onClose }: { rule: TagRule | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const tags = useQuery({ queryKey: ["order-tags"], queryFn: listOrderTags });
  const [form, setForm] = useState<Form>(rule ?? { name: "", tagId: "", match: "all", rules: [{ field: "total", op: "gte", value: "" }], priority: 0, enabled: true });
  const bad = form.rules.some((r) => ruleProblem(r) !== null);
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("fl.error")));
  const save = useMutation({ mutationFn: () => saveTagRule(rule?.id ?? null, form), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["tag-rules"] }); showToast("success", t("fl.saved")); onClose(); }, onError });
  const attempt = useMutation({ mutationFn: () => tryTagRule({ match: form.match, rules: form.rules }), onError });
  const change = (part: Partial<Form>) => { attempt.reset(); setForm({ ...form, ...part }); };
  return (
    <Drawer open onClose={onClose} title={t(rule ? "fl.rules.edit" : "fl.rules.new")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button><Button loading={save.isPending} disabled={!form.name.trim() || !form.tagId || bad} onClick={() => save.mutate()}>{t("fl.save")}</Button></>}>
      <div className="space-y-4">
        <Input label={t("fl.rules.name")} dir="auto" value={form.name} maxLength={80} onChange={(e) => change({ name: e.target.value })} />
        <Select label={t("fl.rules.tag")} value={form.tagId} onChange={(e) => change({ tagId: e.target.value })} options={[{ value: "", label: t("form.choose") }, ...(tags.data?.tags ?? []).filter((x) => !x.archived || x.id === form.tagId).map((x) => ({ value: x.id, label: x.name }))]} />
        {tags.data?.tags.length === 0 ? <p className="text-caption text-warning-dark">{t("fl.tag.none")}</p> : null}
        <RuleEditor match={form.match} rules={form.rules} max={MAX_TAG_RULES} onChange={(match, rules) => change({ match, rules })} />
        <Input label={t("fl.rules.priority")} hint={t("fl.rules.priorityHint")} type="number" min={0} max={100} value={form.priority} onChange={(e) => change({ priority: Math.min(100, Math.max(0, Math.round(Number(e.target.value)))) })} />
        <label className="flex items-center gap-2 text-body2"><input type="checkbox" checked={form.enabled} onChange={(e) => change({ enabled: e.target.checked })} />{t("fl.on")}</label>
        <div className="rounded-lg border border-ink-200 p-3">
          <Button size="sm" variant="outlined" loading={attempt.isPending} disabled={bad} onClick={() => attempt.mutate()}>{t("fl.rules.try")}</Button>
          {attempt.data ? <p className="mt-2 text-caption text-ink-700">{t("fl.rules.tried", { n: formatNumber(attempt.data.matching), of: formatNumber(attempt.data.looked) })}{attempt.data.orders.length > 0 ? ` ${attempt.data.orders.join("، ")}` : ""}</p> : <p className="mt-2 text-caption text-ink-600">{t("fl.rules.tryHint")}</p>}
        </div>
      </div>
    </Drawer>
  );
}
