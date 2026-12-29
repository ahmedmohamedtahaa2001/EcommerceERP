import { useMutation } from "@tanstack/react-query";

import { checkBostaOrder, type BostaOrderCheck } from "../../lib/api/shipping";
import { problemMessage } from "../../lib/api/problem-message";
import { formatDate, formatMoney } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button } from "../../components/ui";

/**
 * Asks Bosta about one order's parcel and shows the answer next to it.
 * Asking changes nothing; linking is a separate button, and only when the
 * parcel was found and belongs to no other order.
 */
export function BostaCheck({
  orderId,
  trackingNumber,
  onLink,
  linking = false,
}: {
  orderId: string;
  /** Ask about this number instead of the one saved from Shopify. */
  trackingNumber?: string | undefined;
  /** Left out when the person may not link. */
  onLink?: ((trackingNumber: string) => void) | undefined;
  linking?: boolean;
}) {
  const t = useT();
  const check = useMutation({ mutationFn: () => checkBostaOrder(orderId, trackingNumber) });
  const r = check.data;
  const canLink = r?.result === "found" && r.trackingNumber !== null && !r.linkedElsewhere && !r.alreadyLinked;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button size="sm" variant="outlined" loading={check.isPending} onClick={() => check.mutate()}>
        {t("match.check")}
      </Button>
      <div role="status" className="text-caption text-ink-700">
        {check.isError ? (
          <span className="text-alert">{problemMessage(check.error, t("match.result.error"))}</span>
        ) : r ? (
          <Result r={r} />
        ) : null}
      </div>
      {canLink && onLink ? (
        <Button size="sm" loading={linking} onClick={() => onLink(r.trackingNumber!)}>
          {t("match.linkNumber", { number: r.trackingNumber! })}
        </Button>
      ) : null}
    </div>
  );
}

function Result({ r }: { r: BostaOrderCheck }) {
  const t = useT();
  if (!r.bosta) return <>{t(`match.result.${r.result}`)}</>;
  return (
    <span className="flex flex-col">
      <span className="font-semibold text-ink-900">{t(`outcome.${r.bosta.outcome}`)}</span>
      <span>
        {t("match.result.state", { state: r.bosta.state })}
        {r.bosta.updatedAt ? ` · ${formatDate(r.bosta.updatedAt)}` : ""}
      </span>
      {r.bosta.codToCollectMinor !== null ? (
        <span>{t("match.result.cod", { amount: formatMoney(r.bosta.codToCollectMinor) })}</span>
      ) : null}
      {r.linkedElsewhere ? (
        <span className="text-alert">{t("match.result.taken")}</span>
      ) : r.result === "ambiguous" ? (
        <span className="text-warning-dark">{t("match.result.differs")}</span>
      ) : null}
    </span>
  );
}
