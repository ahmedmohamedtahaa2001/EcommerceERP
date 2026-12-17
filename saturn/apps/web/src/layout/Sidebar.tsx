import { NavLink, useLocation } from "react-router-dom";
import { useState } from "react";
import type { ReactNode } from "react";
import { SaturnLogo } from "./SaturnLogo";
import { SaturnVersion } from "./SaturnVersion";

import { useT } from "../lib/i18n";
import {
  AlertTriangleIcon,
  ArrowLeftRightIcon,
  BarChartIcon,
  BookmarkIcon,
  BotIcon,
  BoxesIcon,
  ClipboardEditIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  MapPinIcon,
  PackageIcon,
  ScrollTextIcon,
  SettingsIcon,
  ShoppingCartIcon,
  UploadIcon,
  DownloadIcon,
  UsersIcon,
  TruckIcon,
  RotateCcwIcon,
  TrendingUpIcon,
  FileTextIcon,
  CheckCircleIcon,
  PhoneCheckIcon,
  LayersIcon,
  WarehouseIcon,
  TagIcon,
  LifeBuoyIcon,
  WalletIcon,
  SparklesIcon,
  ShieldIcon,
  PlugIcon,
  InboxIcon,
  ChevronDownIcon,
} from "./icons";
import type { NavIconKey } from "./nav-model";
import { MY_WORK_SECTION_KEY, navSectionsFor, visibleNavSections, workspaceNavSections } from "./nav-model";
import { useWorkspace } from "../lib/workspace/useWorkspace";
import { useSession } from "../lib/auth/store";

const ICONS: Record<NavIconKey, ReactNode> = {
  dashboard: <LayoutDashboardIcon />,
  cart: <ShoppingCartIcon />,
  alert: <AlertTriangleIcon />,
  boxes: <BoxesIcon />,
  swap: <ArrowLeftRightIcon />,
  clipboard: <ClipboardEditIcon />,
  bookmark: <BookmarkIcon />,
  pin: <MapPinIcon />,
  package: <PackageIcon />,
  upload: <UploadIcon />,
  download: <DownloadIcon />,
  users: <UsersIcon />,
  chart: <BarChartIcon />,
  scroll: <ScrollTextIcon />,
  key: <KeyRoundIcon />,
  settings: <SettingsIcon />,
  bot: <BotIcon />,
  truck: <TruckIcon />,
  returns: <RotateCcwIcon />,
  trend: <TrendingUpIcon />,
  file: <FileTextIcon />,
  check: <CheckCircleIcon />,
  phone: <PhoneCheckIcon />,
  layers: <LayersIcon />,
  warehouse: <WarehouseIcon />,
  tag: <TagIcon />,
  support: <LifeBuoyIcon />,
  wallet: <WalletIcon />,
  sparkles: <SparklesIcon />,
  shield: <ShieldIcon />,
  plug: <PlugIcon />,
  inbox: <InboxIcon />,
};

/** A menu item's icon, for other places that list menu pages (e.g. the work home). */
export function NavIcon({ icon }: { icon: NavIconKey }) {
  return <>{ICONS[icon]}</>;
}

const EXPANDED_KEY = "saturn.sidebar.expanded";

/** Sections the person opened themselves (the current page's is always open). */
function readExpanded(): Set<string> {
  try {
    const raw = window.localStorage.getItem(EXPANDED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

/** True when `path` is the item's page or one of its sub-pages. */
function isUnder(path: string, to: string): boolean {
  return to === "/" ? path === "/" : path === to || path.startsWith(`${to}/`);
}

export interface SidebarProps {
  /** Icon-only rail on tablets and desktops. */
  collapsed: boolean;
  /** On phones the sidebar is a drawer, shown only when opened. */
  mobileOpen?: boolean;
}


/**
 * Dark `#003520` sidebar (UI_PLAN §6). Sits on the inline-start side — as
 * the first flex child it is right-hand in RTL and left-hand in LTR without
 * any directional classes. Active items get a translucent primary-lightest
 * pill with a gold indicator bar at the inline-start edge.
 */
export function Sidebar({
  collapsed: desktopCollapsed,
  mobileOpen = false,
}: SidebarProps) {
  const t = useT();
  const { session } = useSession();
  const collapsed = desktopCollapsed && !mobileOpen;
  const { pathname } = useLocation();
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const toggleSection = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        window.localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {
        // Private mode: folding still works for this visit.
      }
      return next;
    });
  const workspace = useWorkspace();
  // The role's daily screens come first, under "My work"; the rest keep their sections.
  const sections = workspaceNavSections(
    visibleNavSections(navSectionsFor(session?.user.platformAdmin), session?.user.permissions ?? []),
    workspace.focus,
  );
  // The most specific item wins, so /customers/insights lights up "Customer
  // lifecycle" and not "Customers" too (while /customers/:id keeps Customers).
  const current = sections
    .flatMap((section) => section.items.map((item) => item.to))
    .filter((to) => isUnder(pathname, to))
    .sort((a, b) => b.length - a.length)[0];

  return (
    <aside
      className={`${mobileOpen ? "fixed inset-y-0 start-0 z-40 flex w-72 animate-fade-in shadow-lg" : "hidden"} h-dvh shrink-0 flex-col bg-shell text-white transition-[width] duration-200 md:sticky md:top-0 md:flex md:shadow-none ${
        desktopCollapsed ? "md:w-[4.25rem]" : "md:w-64"
      }`}
    >
      <div className={`flex h-16 shrink-0 items-center gap-2.5 ${collapsed ? "justify-center px-2" : "px-5"}`}>
        <SaturnLogo size={28} className="shrink-0" />
        {collapsed ? null : (
          <span className="flex items-baseline gap-2">
            <span className="text-body1 font-semibold tracking-[0.16em]">{t("app.name")}</span>
            <SaturnVersion className="text-secondary-light/80" />
          </span>
        )}
      </div>

      <nav
        aria-label={t("app.name")}
        className="scroll-thin flex-1 overflow-y-auto px-3 pb-6 pt-1"
      >
        {sections.map((section, sectionIndex) => {
          const holdsCurrent = section.items.some((item) => item.to === current);
          const isMyWork = section.labelKey === MY_WORK_SECTION_KEY;
          // "My work" and a one-item section (Overview) are always open.
          const single = section.items.length === 1;
          const open = collapsed || holdsCurrent || isMyWork || single || expanded.has(section.labelKey);
          const listId = `nav-${section.labelKey.replace(/\W/g, "-")}`;
          const fixed = holdsCurrent || isMyWork || single;
          return (
          <div key={section.labelKey} className={sectionIndex === 0 ? "" : collapsed ? "mt-2" : "mt-4"}>
            {collapsed ? (
              sectionIndex === 0 ? null : <div className="mx-3 mb-2 border-t border-white/10" aria-hidden="true" />
            ) : single && !isMyWork ? null : (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                disabled={fixed}
                onClick={() => toggleSection(section.labelKey)}
                className="group mb-1 flex w-full items-center justify-between rounded-md px-3 py-1 text-small font-medium text-white/55 transition-colors hover:text-white/90 disabled:cursor-default disabled:hover:text-white/55"
              >
                {t(section.labelKey)}
                <span className={`transition-transform duration-200 ${open ? "" : "-rotate-90 rtl:rotate-90"} ${fixed ? "opacity-0" : "opacity-50 group-hover:opacity-100"}`}>
                  <ChevronDownIcon size={14} />
                </span>
              </button>
            )}
            {/* Kept mounted (hidden when folded) so aria-controls always points at it. */}
            <ul id={listId} role="list" hidden={!open} className="flex-col gap-px [&:not([hidden])]:flex">
              {section.items.map((item) => {
                const isActive = item.to === current;
                return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === "/"}
                    title={collapsed ? t(item.labelKey) : undefined}
                    aria-current={isActive ? "page" : undefined}
                    className={`relative flex h-9 items-center gap-3 rounded-md px-3 text-body2 transition-colors duration-150 focus-visible:outline-secondary-light ${
                      isActive
                        ? "bg-white/[0.11] font-medium text-white before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-pill before:bg-secondary"
                        : "text-white/70 hover:bg-white/[0.06] hover:text-white"
                    } ${collapsed ? "justify-center px-0" : ""}`}
                  >
                    <span className={`shrink-0 [&>svg]:h-[18px] [&>svg]:w-[18px] ${isActive ? "text-secondary-light" : ""}`}>{ICONS[item.icon]}</span>
                    <span className={collapsed ? "sr-only" : "truncate"}>{t(item.labelKey)}</span>
                  </NavLink>
                </li>
                );
              })}
            </ul>
          </div>
          );
        })}
      </nav>
    </aside>
  );
}
