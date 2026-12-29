import { useState, useEffect } from "react";
import { useT } from "../../lib/i18n";
import { PARCEL_OUTCOMES, type ParcelOutcome } from "../../lib/api/orders";
import { Button, Modal, Select } from "../../components/ui";

export interface ResolveDialogProps {
  open: boolean;
  onClose: () => void;
  onResolve: (resolution: string, outcome?: ParcelOutcome) => void;
  /** A problem about where a parcel is: ask what the person found. */
  parcel?: boolean;
  /** It may belong to several orders: "not this one's" is an answer too. */
  conflict?: boolean;
  resolving: boolean;
}

export function ResolveDialog({
  open,
  onClose,
  onResolve,
  resolving,
  parcel = false,
  conflict = false,
}: ResolveDialogProps) {
  const t = useT();
  const [resolution, setResolution] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [outcome, setOutcome] = useState<ParcelOutcome | "">("");

  useEffect(() => {
    if (!open) {
      setResolution("");
      setSubmitted(false);
      setOutcome("");
    }
  }, [open]);

  const canSubmit = resolution.trim() !== "" && !resolving && (!parcel || outcome !== "");

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(parcel ? "outcome.open" : "exceptions.resolve.title")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={resolving}
            disabled={!canSubmit}
            onClick={() => {
              setSubmitted(true);
              if (resolution.trim() !== "") {
                onResolve(resolution.trim(), outcome || undefined);
              }
            }}
          >
            {t("action.resolve")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {parcel ? (
          <>
            <Select
              label={t("outcome.what")}
              value={outcome}
              onChange={(event) => setOutcome(event.target.value as ParcelOutcome | "")}
              options={[{ value: "", label: t("outcome.choose") }, ...PARCEL_OUTCOMES.filter((o) => conflict || o !== "not_this_order").map((o) => ({ value: o, label: t(`outcome.${o}`) }))]}
            />
            <p className="text-caption text-ink-600">{t("outcome.info")}</p>
          </>
        ) : null}
        <label
          className="text-body2 font-semibold text-ink-800"
          htmlFor="resolution"
        >
          {t("exceptions.resolve.resolution")}
        </label>
        <textarea
          id="resolution"
          value={resolution}
          onChange={(event) => setResolution(event.target.value)}
          placeholder={t("exceptions.resolve.placeholder")}
          rows={4}
          className="rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body2 text-ink-900 placeholder:text-ink-500 focus:border-primary"
        />
        {submitted && resolution.trim() === "" ? (
          <p className="text-caption font-semibold text-alert">
            {t("exceptions.resolve.required")}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
