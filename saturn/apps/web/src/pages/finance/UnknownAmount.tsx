import { Link } from "react-router-dom";

import { useT } from "../../lib/i18n";

/** Shown in place of a figure that needs a product cost nobody entered, with the way to enter it. */
export function UnknownAmount() {
  const t = useT();
  return (
    <Link to="/finance/costs" title={t("money.unknown.hint")} className="font-medium text-warning-dark underline underline-offset-2">
      {t("money.unknown")}
    </Link>
  );
}
