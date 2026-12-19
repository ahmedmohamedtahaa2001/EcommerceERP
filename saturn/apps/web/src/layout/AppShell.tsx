import { CommandPalette } from "./CommandPalette";
import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";

import { useT } from "../lib/i18n";
import { Breadcrumbs, type Crumb } from "../components/ui/Breadcrumbs";
import { Sidebar } from "./Sidebar";
import { NAV_SECTIONS, PLATFORM_NAV_SECTIONS, requiredPermissionFor } from "./nav-model";
import { useSession } from "../lib/auth/store";
import { EmptyState } from "../components/ui";
import { Topbar } from "./Topbar";
import { OfflineBanner } from "./OfflineBanner";
import { useLiveUpdates } from "../lib/realtime/useLiveUpdates";
import { useActivityToasts } from "../lib/realtime/useActivityToasts";
import { useApplyWorkspaceLayout, useWorkspace } from "../lib/workspace/useWorkspace";

/**
 * App shell (UI_PLAN §6): dark inline-start sidebar + topbar, calm `--flora-bg`
 * content area with `max-w` 1280, breadcrumbs above the routed page.
 * Collapses to icon-only on the sidebar toggle (kept for md+; the sidebar
 * itself is the only chrome on small screens). From 768 to 1279px it starts
 * icon-only so wide tables keep their columns on screen.
 */
const DESKTOP_QUERY = "(min-width: 768px)";
/** Tablets and small laptops: the full sidebar would leave tables too narrow. */
const NARROW_QUERY = "(min-width: 768px) and (max-width: 1279px)";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

export function AppShell() {
  // Icon-only by default on narrow screens; the toggle overrides it.
  const narrow = useMediaQuery(NARROW_QUERY);
  const [choice, setChoice] = useState<boolean | null>(null);
  const collapsed = choice ?? narrow;
  const [mobileOpen, setMobileOpen] = useState(false);
  const t = useT();
  const location = useLocation();

  // A page change on a phone should reveal the page, not leave the menu over it.
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  // Esc closes the phone menu, like any other overlay.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const toggleSidebar = () => {
    if (window.matchMedia(DESKTOP_QUERY).matches) {
      setChoice(!collapsed);
    } else {
      setMobileOpen((value) => !value);
    }
  };

  const crumbs = crumbsFromPath(location.pathname, t);
  // Everyone's changes and every sync show up here without a reload, with a
  // short notice saying what changed.
  const onLiveEvent = useActivityToasts();
  const { session } = useSession();
  useLiveUpdates(onLiveEvent, session?.user.platformAdmin !== true);
  // Role layout: "floor" gives warehouse staff bigger touch targets.
  useApplyWorkspaceLayout(useWorkspace());

  return (
    <div className="flex min-h-dvh bg-bg" dir="inherit">
      {mobileOpen ? (
        <button
          type="button"
          aria-label={t("action.toggleMenu")}
          className="fixed inset-0 z-30 animate-fade-in bg-overlay/50 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}
      <Sidebar collapsed={collapsed} mobileOpen={mobileOpen} />
      <div className="flex min-w-0 flex-1 flex-col">
        <OfflineBanner />
        <Topbar onToggleSidebar={toggleSidebar} />
        <CommandPalette />
        <main id="main" className="mx-auto w-full max-w-wide flex-1 px-4 pb-20 pt-5 sm:px-6 sm:pt-7 lg:px-8">
          {/* One crumb would only repeat the page title; detail pages draw their own. */}
          {crumbs.length > 1 ? (
            <Breadcrumbs items={crumbs} className="mb-4" />
          ) : null}
          <div key={location.pathname} className="animate-fade-up">
            <Guarded />
          </div>
        </main>
      </div>
    </div>
  );
}

/**
 * Derives breadcrumbs from the URL path using nav labels (e.g.
 * `/inventory/movements` → المخازن / حركات المخزون). Detail routes keep the
 * collection crumb and drop the raw id segment.
 */
function crumbsFromPath(path: string, t: (key: string) => string): Crumb[] {
  const segments = path.split("/").filter((segment) => segment !== "");
  const crumbs: Crumb[] = [];
  let accumulated = "";

  for (const segment of segments) {
    accumulated += `/${segment}`;
    if (segment.startsWith(":")) {
      continue;
    }
    const labelKey = findNavLabel(accumulated);
    if (labelKey !== null) {
      crumbs.push({ label: t(labelKey), to: accumulated });
    }
  }

  // A trailing segment that matched no route label is a detail id; keep the
  // previous crumb as the current page instead of showing a raw id.
  if (crumbs.length > 0) {
    const last = crumbs[crumbs.length - 1];
    if (last !== undefined) {
      crumbs[crumbs.length - 1] = { label: last.label, to: undefined };
    }
  }
  return crumbs;
}

function findNavLabel(path: string): string | null {
  for (const section of [...NAV_SECTIONS, ...PLATFORM_NAV_SECTIONS]) {
    for (const item of section.items) {
      if (item.to === path) {
        return item.labelKey;
      }
    }
  }
  return null;
}

/**
 * Shows the page only to people allowed to use it; others get a clear
 * "no access" message instead of an empty form (the API refuses the data
 * either way — this is about not showing a broken screen).
 */
function Guarded() {
  const t = useT();
  const { pathname } = useLocation();
  const { session } = useSession();
  const isPlatformPath = pathname === "/platform" || pathname.startsWith("/platform/");
  // A platform administrator belongs to no business: only the Platform area
  // means anything to them. Everyone else never sees it.
  if (session?.user.platformAdmin) {
    if (!isPlatformPath) return <Navigate to="/platform" replace />;
    return <Outlet />;
  }
  if (isPlatformPath) {
    return <EmptyState title={t("access.deniedTitle")} description={t("access.deniedBody")} />;
  }
  const needed = requiredPermissionFor(pathname);
  const permissions = session?.user.permissions;
  if (needed && permissions && !permissions.includes(needed)) {
    return <EmptyState title={t("access.deniedTitle")} description={t("access.deniedBody")} />;
  }
  return <Outlet />;
}
