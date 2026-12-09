import { useEffect, useState } from "react";

import { Button, Input, Modal } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import type { TeamMember } from "../../lib/api/users";
import { useT } from "../../lib/i18n";
import { validateDetails } from "./member-form";

/**
 * Edits a member's name and sign-in email. Used on the Team page (owners and
 * managers) and on the platform store page (super admin); the caller says
 * how to save.
 */
export function EditMemberModal({
  member,
  onClose,
  onSave,
  saving,
}: {
  member: TeamMember | null;
  onClose: () => void;
  onSave: (change: { fullName: string | null; email: string }) => Promise<unknown>;
  saving: boolean;
}) {
  const t = useT();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    setFullName(member?.fullName ?? "");
    setEmail(member?.email ?? "");
    setTouched(false);
    setServerError(null);
  }, [member]);

  const errors = validateDetails({ email });

  const submit = async () => {
    setTouched(true);
    if (errors.email) return;
    try {
      await onSave({ fullName: fullName.trim() === "" ? null : fullName.trim(), email: email.trim() });
      onClose();
    } catch (error) {
      setServerError(problemMessage(error, t("users.saveFailed")));
    }
  };

  return (
    <Modal
      open={member !== null}
      onClose={onClose}
      title={t("users.edit.title")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button loading={saving} onClick={() => void submit()}>
            {t("action.save")}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
        <Input
          label={t("users.form.name")}
          value={fullName}
          onChange={(event) => setFullName(event.target.value)}
        />
        <Input
          label={t("users.form.email")}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={
            touched && errors.email
              ? t(errors.email === "invalid" ? "users.form.emailInvalid" : "users.form.required")
              : null
          }
          hint={t("users.edit.emailHint")}
          dir="ltr"
          inputMode="email"
          autoComplete="off"
        />
        {serverError ? (
          <p role="alert" className="text-body2 text-alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
