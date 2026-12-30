import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { getRoleChange, updateMember, type TeamMember } from "../../lib/api/users";
import { useT } from "../../lib/i18n";
import { useRoleName } from "../../lib/role-name";
import { Button, ErrorState, Modal, Skeleton, useToast } from "../../components/ui";
import { RightsChange } from "./RightsChange";

/** Shows what the new role gives and takes from this person; only then it can be saved. */
export function RoleChangeDialog({ member, role, onClose }: { member: TeamMember; role: string; onClose: () => void }) {
  const t = useT();
  const name = useRoleName();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["role-change", member.id, role], queryFn: () => getRoleChange(member.id, role), gcTime: 0, staleTime: 0, retry: false });
  const save = useMutation({
    mutationFn: () => updateMember(member.id, { role, seen: q.data!.seen }),
    onSuccess: () => { showToast("success", t("users.saved")); void qc.invalidateQueries({ queryKey: ["users"] }); onClose(); },
    onError: (e) => { showToast("error", problemMessage(e, t("users.saveFailed"))); void q.refetch(); },
  });
  const c = q.data;
  return (
    <Modal open onClose={onClose} title={t("roles.giveTitle", { name: member.fullName ?? member.email })}
      footer={<><Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button><Button disabled={!c || q.isFetching} loading={save.isPending} onClick={() => save.mutate()}>{t("roles.give")}</Button></>}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !c ? <Skeleton className="h-24" /> : (
        <div className="space-y-3">
          <p className="font-semibold text-ink-900">{t("access.change", { from: name(c.from), to: name(c.to) })}</p>
          <RightsChange
            added={[...c.added, ...(c.to.allLocations && !c.from.allLocations ? ["all_locations"] : [])]}
            removed={[...c.removed, ...(c.from.allLocations && !c.to.allLocations ? ["all_locations"] : [])]} />
          {!c.to.allLocations && c.locations === 0 ? <p className="text-ink-900">{t("roles.noPlaces")}</p> : null}
        </div>
      )}
    </Modal>
  );
}
