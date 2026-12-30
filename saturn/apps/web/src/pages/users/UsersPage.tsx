import { Link } from "react-router-dom";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  SearchBar,
  Skeleton,
  StatCard,
  Table,
  Tag,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "../../components/ui";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import {
  inviteMember,
  listMembers,
  removeMember,
  setMemberLocations,
  updateMember,
  type AssignableRole,
  type TeamMember,
} from "../../lib/api/users";
import { listLocations } from "../../lib/api/inventory";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useCan } from "../../lib/auth/use-can";
import { useSession } from "../../lib/auth/store";
import { useRoleName } from "../../lib/role-name";
import { RoleChangeDialog } from "./RoleChangeDialog";
import { EditMemberModal } from "./EditMemberModal";
import { MIN_PASSWORD_LENGTH, validateInvite } from "./member-form";

function problemDetail(error: unknown): string | undefined {
  return error instanceof ApiError
    ? problemMessage(error, "") || undefined
    : undefined;
}

export function UsersPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const canManage = (session?.user.permissions ?? []).includes("users:write");
  const managesRoles = useCan("roles:manage");
  const roleName = useRoleName();
  const [giving, setGiving] = useState<{ member: TeamMember; role: string } | null>(null);
  const query = useQuery({ queryKey: ["users"], queryFn: listMembers });
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<TeamMember | null>(null);
  const [placing, setPlacing] = useState<TeamMember | null>(null);
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["users"] });

  const activeMutation = useMutation({
    mutationFn: (member: TeamMember) =>
      updateMember(member.id, { active: !member.active }),
    onSuccess: async () => {
      setToggling(null);
      toast.showToast("success", t("users.saved"));
      await refresh();
    },
    onError: (error) => {
      setToggling(null);
      toast.showToast("error", problemDetail(error) ?? t("users.saveFailed"));
    },
  });

  const detailsMutation = useMutation({
    mutationFn: ({ id, change }: { id: string; change: { fullName: string | null; email: string } }) =>
      updateMember(id, change),
    onSuccess: async () => {
      toast.showToast("success", t("users.saved"));
      await refresh();
    },
  });

  const removeMutation = useMutation({
    mutationFn: (member: TeamMember) => removeMember(member.id),
    onSuccess: async () => {
      setRemoving(null);
      toast.showToast("success", t("users.removed"));
      await refresh();
    },
    onError: (error) => {
      setRemoving(null);
      toast.showToast("error", problemDetail(error) ?? t("users.removeFailed"));
    },
  });

  const members = query.data?.members ?? [];
  const assignable = query.data?.assignableRoles ?? [];
  // A member is yours to manage when you may assign their current role.
  const manages = (member: TeamMember) =>
    canManage && member.userId !== me && assignable.some((r) => r.role === member.role);
  const needle = search.trim().toLowerCase();
  const visible = members.filter(
    (m) =>
      (roleFilter === "all" || m.role === roleFilter) &&
      (needle === "" ||
        m.email.toLowerCase().includes(needle) ||
        (m.fullName ?? "").toLowerCase().includes(needle)),
  );
  const activeCount = members.filter((m) => m.active).length;
  const nameOf = (m: TeamMember) => roleName({ role: m.role, nameAr: m.roleNameAr, nameEn: m.roleNameEn });
  const roleCounts = [...new Map(members.map((m) => [m.role, nameOf(m)]))]
    .map(([role, label]) => ({ role, label, count: members.filter((m) => m.role === role).length }));

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("users.title")}
        description={t("users.description")}
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              {/* Only the owner holds this right. */}
              {managesRoles ? (
                <>
                  <Link to="/users/roles"><Button variant="outlined">{t("roles.title")}</Button></Link>
                  <Link to="/users/access"><Button variant="outlined">{t("access.open")}</Button></Link>
                </>
              ) : null}
              <Button onClick={() => setAdding(true)}>{t("users.add")}</Button>
            </div>
          ) : null
        }
      />

      {members.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard label={t("users.stats.members")} value={members.length} />
          <StatCard label={t("users.stats.active")} value={activeCount} />
          <StatCard
            label={t("users.stats.inactive")}
            value={members.length - activeCount}
          />
        </div>
      ) : null}

      {members.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder={t("users.searchPlaceholder")}
            className="max-w-sm flex-1"
          />
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("users.col.role")}>
            <FilterChip active={roleFilter === "all"} onClick={() => setRoleFilter("all")}>
              {t("users.filter.all")} · {members.length}
            </FilterChip>
            {roleCounts.map(({ role, label, count }) => (
              <FilterChip key={role} active={roleFilter === role} onClick={() => setRoleFilter(role)}>
                {label} · {count}
              </FilterChip>
            ))}
          </div>
        </div>
      ) : null}

      {canManage && !assignable.some((r) => r.role === "owner") ? (
        <p className="text-caption text-ink-600">{t("users.managerNote")}</p>
      ) : null}

      {query.isLoading ? (
        <Skeleton className="h-40" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : members.length === 0 ? (
        <EmptyState title={t("users.empty")} />
      ) : visible.length === 0 ? (
        <EmptyState title={t("state.empty")} description={t("state.emptyHint")} />
      ) : (
        <div className="rounded-lg bg-surface shadow-sm">
          <Table ariaLabel={t("users.title")} zebra>
            <THead>
              <tr>
                <TH>{t("users.col.name")}</TH>
                <TH>{t("users.col.email")}</TH>
                <TH>{t("users.col.role")}</TH>
                <TH>{t("users.col.locations")}</TH>
                <TH>{t("users.col.status")}</TH>
                <TH>{t("users.col.added")}</TH>
                <TH>
                  <span className="sr-only">{t("users.col.actions")}</span>
                </TH>
              </tr>
            </THead>
            <tbody>
              {visible.map((member) => {
                const editable = manages(member);
                const isMe = member.userId === me;
                return (
                  <TR key={member.id}>
                    <TD>
                      <span className="font-semibold text-ink-900">{member.fullName ?? "—"}</span>
                      {isMe ? (
                        <Tag tone="primary" className="ms-2">
                          {t("users.you")}
                        </Tag>
                      ) : null}
                    </TD>
                    <TD dir="ltr" className="font-mono">
                      {member.email}
                    </TD>
                    <TD>
                      {editable ? (
                        <select
                          aria-label={t("users.col.role")}
                          value={member.role}
                          onChange={(event) =>
                            setGiving({ member, role: event.target.value })
                          }
                          className="h-9 rounded-sm border border-ink-300 bg-surface px-2 text-body2"
                        >
                          {assignable.map((r) => (
                            <option key={r.role} value={r.role}>
                              {roleName(r)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Tag tone="neutral">{nameOf(member)}</Tag>
                      )}
                    </TD>
                    <TD>
                      {member.allLocations ? (
                        <Tag tone="neutral">{t("users.locations.all")}</Tag>
                      ) : editable ? (
                        <Button variant="text" size="sm" onClick={() => setPlacing(member)}>
                          {member.locationIds.length === 0
                            ? t("users.locations.none")
                            : t("users.locations.count").replace(
                                "{count}",
                                String(member.locationIds.length),
                              )}
                        </Button>
                      ) : (
                        <span className="text-body2 text-ink-600">
                          {member.locationIds.length === 0
                            ? t("users.locations.none")
                            : t("users.locations.count").replace(
                                "{count}",
                                String(member.locationIds.length),
                              )}
                        </span>
                      )}
                    </TD>
                    <TD>
                      <Tag tone={member.active ? "success" : "neutral"}>
                        {member.active ? t("users.active") : t("users.inactive")}
                      </Tag>
                    </TD>
                    <TD className="text-ink-600">{formatDate(member.createdAt)}</TD>
                    <TD>
                      <div className="flex flex-wrap justify-end gap-1">
                        {editable || (isMe && canManage) ? (
                          <Button variant="text" size="sm" onClick={() => setEditing(member)}>
                            {t("users.edit")}
                          </Button>
                        ) : null}
                        {editable ? (
                          <>
                            <Button variant="text" size="sm" onClick={() => setToggling(member)}>
                              {member.active ? t("users.deactivate") : t("users.activate")}
                            </Button>
                            <Button
                              variant="danger-text"
                              size="sm"
                              onClick={() => setRemoving(member)}
                            >
                              {t("users.remove")}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}

      {/* Mounted only while open, so a cancelled draft (email, password) never comes back. */}
      {adding ? (
        <AddMemberModal
          open
          onClose={() => setAdding(false)}
          roles={assignable}
        />
      ) : null}
      {giving ? <RoleChangeDialog member={giving.member} role={giving.role} onClose={() => setGiving(null)} /> : null}
      {placing && (
        <LocationsModal member={placing} onClose={() => setPlacing(null)} />
      )}
      <EditMemberModal
        member={editing}
        onClose={() => setEditing(null)}
        saving={detailsMutation.isPending}
        onSave={(change) => detailsMutation.mutateAsync({ id: editing!.id, change })}
      />

      <ConfirmDialog
        open={toggling !== null}
        onClose={() => setToggling(null)}
        onConfirm={() => toggling && activeMutation.mutate(toggling)}
        title={
          toggling?.active
            ? t("users.deactivate.title")
            : t("users.activate.title")
        }
        body={
          toggling?.active
            ? t("users.deactivate.body", { name: toggling.email })
            : t("users.activate.body", { name: toggling?.email ?? "" })
        }
        confirmLabel={
          toggling?.active ? t("users.deactivate") : t("users.activate")
        }
        loading={activeMutation.isPending}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && removeMutation.mutate(removing)}
        title={t("users.remove.title")}
        body={t("users.remove.body", { name: removing?.fullName ?? removing?.email ?? "" })}
        confirmLabel={t("users.remove")}
        loading={removeMutation.isPending}
      />
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-caption font-semibold transition-colors ${
        active
          ? "border-primary bg-primary text-on-accent"
          : "border-ink-300 bg-surface text-ink-700 hover:bg-ink-100"
      }`}
    >
      {children}
    </button>
  );
}

function AddMemberModal({
  open,
  onClose,
  roles,
}: {
  open: boolean;
  onClose: () => void;
  /** The roles the caller may hand out. */
  roles: AssignableRole[];
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [values, setValues] = useState({
    email: "",
    fullName: "",
    role: "",
    password: "",
  });
  const roleName = useRoleName();
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = validateInvite(values);

  const mutation = useMutation({
    mutationFn: () =>
      inviteMember({
        email: values.email.trim(),
        fullName: values.fullName.trim() || undefined,
        role: values.role,
        password: values.password,
      }),
    onSuccess: async () => {
      toast.showToast("success", t("users.added"));
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      setValues({ email: "", fullName: "", role: "", password: "" });
      setTouched(false);
      setServerError(null);
      onClose();
    },
    onError: (error) =>
      setServerError(problemDetail(error) ?? t("users.addFailed")),
  });

  const fieldError = (code: string | undefined, message: string) =>
    touched && code ? message : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("users.add")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setTouched(true);
              if (Object.keys(errors).length === 0) mutation.mutate();
            }}
          >
            {t("users.add.submit")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <Input
          label={t("users.form.email")}
          value={values.email}
          onChange={(event) =>
            setValues((current) => ({ ...current, email: event.target.value }))
          }
          error={fieldError(
            errors.email,
            t(
              errors.email === "invalid"
                ? "users.form.emailInvalid"
                : "users.form.required",
            ),
          )}
          dir="ltr"
          inputMode="email"
        />
        <Input
          label={t("users.form.name")}
          value={values.fullName}
          onChange={(event) =>
            setValues((current) => ({
              ...current,
              fullName: event.target.value,
            }))
          }
        />
        <label className="flex flex-col gap-1 text-body2 text-ink-800">
          {t("users.col.role")}
          <select
            value={values.role}
            onChange={(event) =>
              setValues((current) => ({ ...current, role: event.target.value }))
            }
            aria-invalid={touched && errors.role ? true : undefined}
            className="h-11 rounded-sm border border-ink-300 bg-surface px-3 text-body1"
          >
            <option value="" disabled>
              {t("users.form.chooseRole")}
            </option>
            {roles.map((r) => (
              <option key={r.role} value={r.role}>
                {roleName(r)}
              </option>
            ))}
          </select>
          {touched && errors.role ? (
            <span role="alert" className="text-caption text-alert">
              {t("users.form.required")}
            </span>
          ) : null}
        </label>
        <Input
          label={t("users.form.password")}
          type="password"
          value={values.password}
          onChange={(event) =>
            setValues((current) => ({
              ...current,
              password: event.target.value,
            }))
          }
          hint={t("users.form.passwordHint", { min: MIN_PASSWORD_LENGTH })}
          error={fieldError(
            errors.password,
            t("users.form.passwordShort", { min: MIN_PASSWORD_LENGTH }),
          )}
        />
        {serverError ? (
          <p role="alert" className="text-body2 text-danger">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function LocationsModal({
  member,
  onClose,
}: {
  member: TeamMember;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const locations = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(member.locationIds),
  );

  const mutation = useMutation({
    mutationFn: () => setMemberLocations(member.id, [...selected]),
    onSuccess: async () => {
      toast.showToast("success", t("users.saved"));
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      onClose();
    },
    onError: (error) =>
      toast.showToast("error", problemDetail(error) ?? t("users.saveFailed")),
  });

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal
      open
      onClose={onClose}
      title={`${t("users.locations.title")}: ${member.fullName ?? member.email}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button loading={mutation.isPending} onClick={() => mutation.mutate()}>
            {t("users.locations.save")}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-body2 text-ink-600">{t("users.locations.help")}</p>
      {locations.isLoading ? (
        <Skeleton className="h-24" />
      ) : locations.isError ? (
        <ErrorState error={locations.error} onRetry={() => void locations.refetch()} />
      ) : (
        <ul className="flex flex-col gap-2">
          {(locations.data?.locations ?? []).map((location) => (
            <li key={location.id}>
              <label className="flex items-center gap-2 text-body1">
                <input
                  type="checkbox"
                  checked={selected.has(location.id)}
                  onChange={() => toggle(location.id)}
                />
                {location.name}
                {location.code ? (
                  <span className="font-mono text-ink-500" dir="ltr">
                    {location.code}
                  </span>
                ) : null}
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
