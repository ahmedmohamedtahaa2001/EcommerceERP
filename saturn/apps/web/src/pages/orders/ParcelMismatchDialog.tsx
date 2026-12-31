import { ConfirmDialog } from "../../components/ui";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";

const DOUBTS = ["bosta-parcel-other-order", "bosta-parcel-other-phone"];
/** The parcel looks like somebody else's: linked only when a person says it is right. */
export const looksWrong = (error: unknown): boolean => DOUBTS.includes(problemCode(error) ?? "");

export function ParcelMismatchDialog({ error, busy, onClose, onLink }: { error: unknown; busy: boolean; onClose: () => void; onLink: () => void }) {
  const t = useT();
  return (
    <ConfirmDialog open={error !== null} onClose={onClose} loading={busy} title={t("mismatch.title")} confirmLabel={t("mismatch.link")} onConfirm={onLink}
      body={<><p>{error ? problemMessage(error, "") : ""}</p><p className="mt-2">{t("mismatch.body")}</p></>} />
  );
}
