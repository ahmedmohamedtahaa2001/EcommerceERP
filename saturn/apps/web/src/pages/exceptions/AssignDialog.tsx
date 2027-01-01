import { useState, useEffect } from "react";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { Button, Modal, Select } from "../../components/ui";
import { useQuery } from "@tanstack/react-query";
import { listMembers } from "../../lib/api/users";
import { useCan } from "../../lib/auth/use-can";

export interface AssignDialogProps {
  open: boolean;
  onClose: () => void;
  onAssign: (ownerId: string) => void;
  assigning: boolean;
}

export function AssignDialog({
  open,
  onClose,
  onAssign,
  assigning,
}: AssignDialogProps) {
  const t = useT();
  const { session } = useSession();
  const me = session?.user.id ?? "";
  const [ownerId, setOwnerId] = useState(me);
  // Without the right to see the team, a person can still take the problem themselves.
  const canSeeTeam = useCan("users:read");
  const team = useQuery({ queryKey: ["team-members"], queryFn: listMembers, enabled: open && canSeeTeam, staleTime: 300_000 });
  const people = (team.data?.members ?? []).filter((m) => m.active && m.userId !== session?.user.id);

  useEffect(() => {
    if (!open) {
      setOwnerId("");
    } else if (me) {
      setOwnerId(me);
    }
  }, [open, me]);

  const canSubmit = ownerId.trim() !== "" && !assigning;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("exceptions.assign.title")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={assigning}
            disabled={!canSubmit}
            onClick={() => {
              if (ownerId.trim() !== "") {
                onAssign(ownerId.trim());
              }
            }}
          >
            {t("action.assign")}
          </Button>
        </>
      }
    >
      <Select
        label={t("exceptions.assign.ownerId")}
        value={ownerId}
        onChange={(event) => setOwnerId(event.target.value)}
        options={[
          ...(me ? [{ value: me, label: t("exceptions.assign.me") }] : []),
          ...people.map((m) => ({ value: m.userId, label: m.fullName ?? m.email })),
        ]}
      />
    </Modal>
  );
}
