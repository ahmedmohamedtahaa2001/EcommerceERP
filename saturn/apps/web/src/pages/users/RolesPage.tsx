import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rightsChange, toggleRight } from "@saturn/domain";

import { problemMessage } from "../../lib/api/problem-message";
import { createRole, deleteRole, listRoles, updateRole, type Right, type Role, type RoleDraft } from "../../lib/api/roles";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useRoleName } from "../../lib/role-name";
import { Button, Card, Checkbox, ConfirmDialog, ErrorState, Input, Modal, PageHeader, Skeleton, Tag, useToast } from "../../components/ui";
import { RightsChange } from "./RightsChange";

interface Editing { role: Role | null; copiedFrom?: string; dropped: string[]; draft: RoleDraft }
const EMPTY: RoleDraft = { nameAr: "", nameEn: "", description: "", rights: [], allLocations: false };
const draftOf = (r: Role): RoleDraft => ({ nameAr: r.nameAr, nameEn: r.nameEn, description: r.description ?? "", rights: r.rights, allLocations: r.allLocations });

/** The owner's roles: SATURN's own to look at and copy, and the business's own to change. */
export function RolesPage() {
  const t = useT();
  const name = useRoleName();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ role: Role; what: "delete" | "active" } | null>(null);
  const inEditor = editing !== null;
  useEffect(() => { window.scrollTo(0, 0); }, [inEditor]);
  const q = useQuery({ queryKey: ["roles"], queryFn: listRoles });
  const act = useMutation({
    mutationFn: async ({ role, what }: { role: Role; what: "delete" | "active" }) => {
      if (what === "delete") await deleteRole(role.id);
      else await updateRole(role.id, { version: role.version, active: !role.active });
    },
    onSuccess: () => showToast("success", t("roles.saved")),
    onError: (e) => showToast("error", problemMessage(e, t("users.saveFailed"))),
    onSettled: () => { setAsking(null); void qc.invalidateQueries({ queryKey: ["roles"] }); void qc.invalidateQueries({ queryKey: ["users"] }); },
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const { roles, rights, policy } = q.data;
  const named = (r: Role) => name({ role: r.key, nameAr: r.nameAr, nameEn: r.nameEn });
  if (editing) return <Editor start={editing} rights={rights} onClose={() => setEditing(null)} />;

  const copy = (r: Role) => {
    const free = new Set(rights.filter((x) => x.inCustomRoles).map((x) => x.key));
    setEditing({
      role: null, copiedFrom: r.key, dropped: r.rights.filter((x) => !free.has(x)),
      draft: { ...draftOf(r), nameAr: `نسخة من ${r.nameAr}`.slice(0, 60), nameEn: `Copy of ${r.nameEn}`.slice(0, 60), rights: r.rights.filter((x) => free.has(x)) },
    });
  };
  const card = (r: Role) => (
    <Card key={r.id} className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-subtitle2 font-semibold text-ink-900">{named(r)}</h3>
          {r.description ? <p className="text-body2 text-ink-700">{r.description}</p> : null}
          <p className="text-caption text-ink-600">{t("roles.facts", { rights: formatNumber(r.rights.length), people: formatNumber(r.people.length) })}</p>
        </div>
        <div className="flex gap-1">
          {r.approvedOnly && policy === "current" ? <Tag tone="warning">{t("roles.waits")}</Tag> : null}
          {r.active ? null : <Tag tone="neutral">{t("roles.off")}</Tag>}
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="text" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{t("roles.show")}</Button>
        <Button size="sm" variant="text" onClick={() => copy(r)}>{t("roles.duplicate")}</Button>
        {r.system ? null : (
          <>
            <Button size="sm" variant="text" onClick={() => setEditing({ role: r, dropped: [], draft: draftOf(r) })}>{t("roles.edit")}</Button>
            <Button size="sm" variant="text" onClick={() => setAsking({ role: r, what: "active" })}>{t(r.active ? "roles.turnOff" : "roles.turnOn")}</Button>
            <Button size="sm" variant="danger-text" disabled={r.people.length > 0} onClick={() => setAsking({ role: r, what: "delete" })}>{t("roles.delete")}</Button>
          </>
        )}
      </div>
      {!r.system && r.people.length > 0 ? <p className="text-caption text-ink-600">{t("roles.inUse", { names: r.people.map((p) => p.name).join("، ") })}</p> : null}
      {open === r.id ? (
        <ul className="list-disc ps-5 text-body2 text-ink-800">
          {r.allLocations ? <li>{t("right.all_locations")}</li> : null}
          {r.rights.map((x) => <li key={x}>{t(`right.${x}`)}</li>)}
        </ul>
      ) : null}
    </Card>
  );
  const own = roles.filter((r) => !r.system);
  return (
    <div className="space-y-6">
      <PageHeader title={t("roles.title")} description={t("roles.description")}
        actions={<div className="flex flex-wrap gap-2">
          <Link to="/users/access"><Button variant="outlined">{t("access.open")}</Button></Link>
          <Button onClick={() => setEditing({ role: null, dropped: [], draft: EMPTY })}>{t("roles.add")}</Button>
        </div>} />
      {policy === "current" ? <p className="text-body2 text-ink-700">{t("roles.beforeSwitch")}</p> : null}
      <section className="space-y-3">
        <h2 className="text-subtitle1 font-semibold text-ink-900">{t("roles.own")}</h2>
        {own.length === 0 ? <p className="text-body2 text-ink-600">{t("roles.none")}</p> : <div className="grid gap-3 lg:grid-cols-2">{own.map(card)}</div>}
      </section>
      <section className="space-y-3">
        <h2 className="text-subtitle1 font-semibold text-ink-900">{t("roles.system")}</h2>
        <div className="grid gap-3 lg:grid-cols-2">{roles.filter((r) => r.system).map(card)}</div>
      </section>
      <ConfirmDialog open={asking !== null} onClose={() => setAsking(null)} onConfirm={() => asking && act.mutate(asking)} loading={act.isPending}
        title={asking ? t(asking.what === "delete" ? "roles.deleteTitle" : asking.role.active ? "roles.offTitle" : "roles.onTitle", { name: named(asking.role) }) : ""}
        body={t(asking?.what === "delete" ? "roles.deleteBody" : asking?.role.active ? "roles.offBody" : "roles.onBody")}
        confirmLabel={t(asking?.what === "delete" ? "roles.delete" : asking?.role.active ? "roles.turnOff" : "roles.turnOn")} />
    </div>
  );
}

function Editor({ start, rights, onClose }: { start: Editing; rights: Right[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [draft, setDraft] = useState(start.draft);
  const [checking, setChecking] = useState(false);
  const before = start.role ? draftOf(start.role) : EMPTY;
  const reach = (d: RoleDraft) => [...d.rights, ...(d.allLocations ? ["all_locations"] : [])];
  const change = rightsChange(reach(before), reach(draft));
  const save = useMutation({
    mutationFn: () => start.role
      ? updateRole(start.role.id, { ...draft, version: start.role.version, addedRights: change.added })
      : createRole({ ...draft, ...(start.copiedFrom ? { copiedFrom: start.copiedFrom } : {}) }),
    onSuccess: () => { showToast("success", t("roles.saved")); onClose(); },
    onError: (e) => { setChecking(false); showToast("error", problemMessage(e, t("users.saveFailed"))); },
    onSettled: () => { void qc.invalidateQueries({ queryKey: ["roles"] }); void qc.invalidateQueries({ queryKey: ["users"] }); },
  });
  const modules = [...new Set(rights.map((r) => r.module))];
  const named = draft.nameAr.trim().length >= 2 || draft.nameEn.trim().length >= 2;
  const same = start.role !== null && JSON.stringify(before) === JSON.stringify(draft);
  const affected = start.role?.people.filter((p) => p.active) ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title={t(start.role ? "roles.editTitle" : "roles.add")} description={t("roles.editHint")} />
      {start.dropped.length > 0 ? (
        <p role="note" className="text-body2 text-ink-900">{t("roles.dropped", { rights: start.dropped.map((r) => t(`right.${r}`)).join("، ") })}</p>
      ) : null}
      <Card className="grid gap-3 p-4 sm:grid-cols-2">
        <Input label={t("roles.nameAr")} dir="rtl" maxLength={60} value={draft.nameAr} onChange={(e) => setDraft({ ...draft, nameAr: e.target.value })} />
        <Input label={t("roles.nameEn")} dir="ltr" maxLength={60} value={draft.nameEn} onChange={(e) => setDraft({ ...draft, nameEn: e.target.value })} />
        <div className="sm:col-span-2"><Input label={t("roles.about")} maxLength={300} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></div>
        <div className="sm:col-span-2"><Checkbox label={t("right.all_locations")} checked={draft.allLocations} onChange={(allLocations) => setDraft({ ...draft, allLocations })} /></div>
      </Card>
      <div className="gap-3 lg:columns-2">
        {modules.map((m) => (
          <Card key={m} className="mb-3 break-inside-avoid space-y-2 p-4">
            <h2 className="text-subtitle2 font-semibold text-ink-900">{t(`rights.module.${m}`)}</h2>
            {rights.filter((r) => r.module === m).map((r) => (
              <Checkbox key={r.key} disabled={!r.inCustomRoles} checked={draft.rights.includes(r.key)}
                label={r.inCustomRoles ? t(`right.${r.key}`) : `${t(`right.${r.key}`)} (${t("roles.reserved")})`}
                onChange={() => setDraft({ ...draft, rights: toggleRight(draft.rights, r.key) })} />
            ))}
          </Card>
        ))}
      </div>
      <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-ink-300 bg-surface p-3">
        <span className="me-auto text-body2 text-ink-700">{t("roles.changeCount", { added: formatNumber(change.added.length), removed: formatNumber(change.removed.length) })}</span>
        <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
        <Button disabled={!named || draft.rights.length === 0 || same} onClick={() => setChecking(true)}>{t("roles.review")}</Button>
      </div>
      <Modal open={checking} onClose={() => setChecking(false)} title={t("roles.checkTitle")}
        footer={<><Button variant="ghost" onClick={() => setChecking(false)}>{t("roles.back")}</Button><Button loading={save.isPending} onClick={() => save.mutate()}>{t("roles.save")}</Button></>}>
        <RightsChange {...change} />
        {start.role ? <p className="mt-3 font-semibold text-ink-900">{affected.length > 0 ? t("roles.affects", { names: affected.map((p) => p.name).join("، ") }) : t("roles.affectsNobody")}</p> : null}
      </Modal>
    </div>
  );
}
