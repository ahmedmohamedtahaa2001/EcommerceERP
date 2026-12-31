import { Button, Modal } from "../../components/ui";
import { useT } from "../../lib/i18n";

/** A message without a clear answer: a person says what is known. Nothing is sent from here. */
export function SettleDialog({ open, busy, onClose, onSettle, mayArrive = true, aboutMessage = true }: { open: boolean; mayArrive?: boolean; aboutMessage?: boolean; busy: boolean; onClose: () => void; onSettle: (outcome: "arrived" | "closed") => void }) {
  const t = useT();
  return (
    <Modal open={open} onClose={onClose} title={t(aboutMessage ? "st.title" : "st.titleStep")} footer={(
      <>
        <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
        <Button variant="outlined" disabled={busy} onClick={() => onSettle("closed")}>{t("st.closed")}</Button>
        {mayArrive ? <Button disabled={busy} onClick={() => onSettle("arrived")}>{t("st.arrived")}</Button> : null}
      </>
    )}>
      <p className="text-body2 text-ink-700">{t(aboutMessage ? "st.body" : "st.bodyStep")}</p>
      <ul className="mt-3 list-disc space-y-1 ps-5 text-body2 text-ink-700">{mayArrive ? <li>{t("st.arrivedHint")}</li> : null}<li>{t("st.closedHint")}</li></ul>
      {aboutMessage && !mayArrive ? <p className="mt-3 text-body2 text-warning-dark">{t("st.askColleague")}</p> : null}
    </Modal>
  );
}
