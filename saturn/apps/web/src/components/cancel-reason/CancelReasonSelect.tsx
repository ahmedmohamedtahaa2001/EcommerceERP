import { CANCEL_REASONS, type CancelReason } from "../../lib/call-queue";
import { useT } from "../../lib/i18n";
import { Select } from "../ui";

/** Why an order is cancelled: one list everywhere, so the reasons can be counted. */
export function CancelReasonSelect({ value, onChange, withOther = true }: {
  value: CancelReason | "";
  onChange: (reason: CancelReason | "") => void;
  /** "Other" needs a note; leave it out where there is no place for one. */
  withOther?: boolean;
}) {
  const t = useT();
  return (
    <Select
      label={t("call.reason")}
      value={value}
      onChange={(e) => onChange(e.target.value as CancelReason | "")}
      options={[
        { value: "", label: t("call.reason.choose") },
        ...CANCEL_REASONS.filter((r) => withOther || r !== "other").map((r) => ({ value: r, label: t(`call.reason.${r}`) })),
      ]}
    />
  );
}
