import { render } from "@testing-library/react";
import type { ReactElement } from "react";

import { I18nContext } from "../lib/i18n";

/** Renders `ui` with the console in Arabic (the default locale is English). */
export function renderArabic(ui: ReactElement) {
  return render(
    <I18nContext.Provider value={{ locale: "ar", setLocale: () => undefined }}>{ui}</I18nContext.Provider>,
  );
}
