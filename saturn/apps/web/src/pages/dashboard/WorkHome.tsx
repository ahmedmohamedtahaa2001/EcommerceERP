import { Link } from "react-router-dom";

import { PageHeader } from "../../components/ui";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { MY_WORK_SECTION_KEY, navSectionsFor, visibleNavSections, workspaceNavSections } from "../../layout/nav-model";
import { NavIcon } from "../../layout/Sidebar";
import type { RoleWorkspace } from "../../lib/workspace/role-workspace";
import { NeedsYouNow } from "./NeedsYouNow";
import { TodayPanel } from "./TodayPanel";

/**
 * Home for roles that work from a few screens all day (warehouse, support,
 * finance, sales…): their daily screens as big tiles, then today's orders
 * panels when they may read orders. Owners and managers keep the business
 * dashboard.
 */
export function WorkHome({ greeting, workspace }: { greeting: string; workspace: RoleWorkspace }) {
  const t = useT();
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const canReadOrders = permissions.includes("orders:read");
  const myWork = workspaceNavSections(
    visibleNavSections(navSectionsFor(session?.user.platformAdmin), permissions),
    workspace.focus,
  ).find((section) => section.labelKey === MY_WORK_SECTION_KEY);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={greeting} description={t("work.home.description")} />

      {myWork ? (
        <section aria-labelledby="my-work-title" className="flex flex-col gap-3">
          <h2 id="my-work-title" className="text-subtitle2 font-semibold text-ink-900">
            {t("nav.section.myWork")}
          </h2>
          <ul role="list" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {myWork.items.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className="flex min-h-[4.5rem] items-center gap-3 rounded-lg border border-ink-200 bg-surface p-4 text-body1 font-semibold text-ink-900 shadow-xs transition-colors hover:border-primary/40 hover:bg-primary-lightest/40"
                >
                  <span
                    aria-hidden="true"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary-lightest text-primary-dark [&>svg]:h-5 [&>svg]:w-5"
                  >
                    <NavIcon icon={item.icon} />
                  </span>
                  {t(item.labelKey)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {canReadOrders ? <TodayPanel /> : null}
      {canReadOrders ? <NeedsYouNow /> : null}
    </div>
  );
}
