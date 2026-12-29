import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { Button } from "./Button";
import { Modal } from "./Modal";

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  loading?: boolean;
  /** Something in the body must be filled in first. */
  confirmDisabled?: boolean;
}

/** Destructive-action confirmation: alert-toned primary button. */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel,
  loading = false,
  confirmDisabled = false,
}: ConfirmDialogProps) {
  const t = useT();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={loading}
            disabled={confirmDisabled}
            onClick={onConfirm}
            variant="danger"
          >
            {confirmLabel ?? t("action.confirm")}
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
