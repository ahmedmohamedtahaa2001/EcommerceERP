import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { countOpenExceptions } from "../lib/api/orders";
import type { ReactNode } from "react";

import { Avatar } from "../components/ui/Avatar";
import { Badge } from "../components/ui/Badge";
import { IconButton } from "../components/ui/IconButton";
import { useQueryClient } from "@tanstack/react-query";

import { logout, useSession } from "../lib/auth/store";
import { useLocale, useT } from "../lib/i18n";
import { setDensity, useDensity } from "../lib/ui-prefs/density";
import { setThemePref, useThemePref, type ThemePref } from "../lib/ui-prefs/theme";
import { allowedQuickActions } from "../lib/workspace/role-workspace";
import { useWorkspace } from "../lib/workspace/useWorkspace";
import { Button } from "../components/ui/Button";
import { BellIcon, ChevronDownIcon, LogOutIcon, MenuIcon, PanelLeftIcon, RowsIcon, SearchIcon, SettingsIcon } from "./icons";
import { SyncStatus } from "./SyncStatus";
import { NAV_SECTIONS } from "./nav-model";

export interface TopbarProps {
  onToggleSidebar: () => void;
}

/** Global topbar: sidebar toggle, search, AR/EN switch, bell, user menu. */
export function Topbar({ onToggleSidebar }: TopbarProps) {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const canSeeOrders =
    session?.user.permissions?.includes("orders:read") ?? false;
  const openExceptions = useQuery({
    queryKey: ["exceptions", "count"],
    queryFn: countOpenExceptions,
    enabled: canSeeOrders,
    refetchInterval: 60_000,
  });
  const openCount = openExceptions.data?.open ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (
        menuRef.current !== null &&
        !menuRef.current.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [menuOpen]);

  const queryClient = useQueryClient();
  const user = session?.user;
  const displayName = user?.fullName ?? user?.email ?? t("app.name");
  const workspace = user?.workspace ?? null;
  const store = workspace?.store ?? null;
  const canManageStore = user?.permissions?.includes("settings:write") ?? false;

  const handleLogout = async (): Promise<void> => {
    await logout();
    // Drop the previous user's session and data from memory before /login.
    queryClient.clear();
    void navigate("/login");
  };

  const context = usePageContext();

  const openPalette = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true }));
  const isMac = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac");

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-ink-200/80 bg-bg/80 px-3 backdrop-blur-xl backdrop-saturate-150 sm:gap-3 sm:px-4 lg:px-6">
      <IconButton aria-label={t("action.toggleMenu")} onClick={onToggleSidebar} className="-ms-1">
        <span className="inline-flex md:hidden">
          <MenuIcon size={20} />
        </span>
        <span className="hidden md:inline-flex">
          <PanelLeftIcon size={18} />
        </span>
      </IconButton>
      {context && t(context.section) !== t(context.item) ? (
        <nav aria-label={t("topbar.where")} className="hidden min-w-0 shrink items-center gap-1.5 text-body2 xl:flex">
          <span className="truncate text-ink-500">{t(context.section)}</span>
          <span aria-hidden="true" className="text-ink-300">/</span>
          <span className="truncate font-medium text-ink-900" aria-current="page">{t(context.item)}</span>
        </nav>
      ) : null}

      {/* One way in: pages, actions and order search all live in the ⌘K palette. */}
      <button
        type="button"
        onClick={openPalette}
        aria-keyshortcuts="Meta+K Control+K"
        className="flex h-9 min-w-0 max-w-md flex-1 items-center gap-2 rounded-lg border border-ink-200 bg-surface px-3 text-start text-body2 text-ink-500 shadow-xs transition-[border-color,box-shadow] duration-200 hover:border-ink-300 hover:shadow-sm xl:ms-4"
      >
        <SearchIcon size={16} className="shrink-0" />
        <span className="truncate">{t("topbar.searchPlaceholder")}</span>
        <kbd className="ms-auto hidden shrink-0 rounded border border-ink-200 bg-surface px-1.5 font-sans text-caption text-ink-600 sm:inline-block" dir="ltr">
          {isMac ? "⌘K" : "Ctrl K"}
        </kbd>
      </button>

      <div className="ms-auto flex items-center gap-0.5 sm:gap-1">
        <SyncStatus />
        <PrimaryQuickAction />
        <LocaleToggleButton />

        <div className="relative">
          <IconButton
            aria-label={openCount > 0 ? `${t("topbar.notifications")} (${openCount})` : t("topbar.notifications")}
            onClick={() => void navigate("/exceptions")}
          >
            <BellIcon size={18} />
          </IconButton>
          {openCount > 0 ? (
            <Badge title={t("nav.exceptions")} className="pointer-events-none absolute end-0.5 top-0.5">
              {openCount > 99 ? "99+" : openCount}
            </Badge>
          ) : null}
        </div>

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label={displayName}
            className="ms-1 flex items-center gap-1 rounded-pill p-0.5 pe-1.5 transition-colors hover:bg-ink-100"
          >
            <Avatar name={displayName} size="sm" />
            <span className="hidden text-ink-500 sm:inline-flex">
              <ChevronDownIcon size={14} />
            </span>
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute end-0 top-full z-40 mt-2 w-72 origin-top animate-pop rounded-lg border border-ink-200 bg-surface p-1.5 shadow-lg"
            >
              <div className="flex items-center gap-3 px-3 pb-3 pt-2">
                <Avatar name={displayName} size="md" />
                <div className="min-w-0">
                  <p className="truncate text-body2 font-semibold text-ink-900">{displayName}</p>
                  <p className="truncate text-caption text-ink-600" dir="ltr">{user?.email ?? ""}</p>
                </div>
              </div>
              {workspace !== null ? (
                <dl className="mx-1.5 mb-1.5 flex flex-col gap-2 rounded-md bg-ink-100/70 px-3 py-2.5 text-body2">
                  <AccountRow label={t("topbar.account.business")} value={workspace.businessName} />
                  <AccountRow
                    label={t("topbar.account.store")}
                    value={
                      store === null
                        ? t("topbar.account.noStore")
                        : store.active
                          ? store.shopDomain
                          : `${store.shopDomain} (${t("topbar.account.storePaused")})`
                    }
                    ltr={store !== null}
                    muted={store === null}
                  />
                </dl>
              ) : null}
              <DensityMenuItem />
              <ThemeMenuItem />
              {canManageStore && workspace !== null ? (
                <MenuButton
                  icon={<SettingsIcon size={16} />}
                  label={store === null ? t("topbar.account.connectStore") : t("topbar.account.manageStore")}
                  onSelect={() => {
                    setMenuOpen(false);
                    void navigate("/integrations");
                  }}
                />
              ) : null}
              <div className="my-1 border-t border-ink-200" />
              <MenuButton
                icon={<LogOutIcon size={16} />}
                label={t("action.logout")}
                onSelect={() => {
                  setMenuOpen(false);
                  void handleLogout();
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function AccountRow({
  label,
  value,
  ltr = false,
  muted = false,
}: {
  label: string;
  value: string;
  ltr?: boolean;
  muted?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-caption text-ink-600">{label}</dt>
      <dd
        dir={ltr ? "ltr" : "auto"}
        className={`truncate font-semibold ${muted ? "text-ink-500" : "text-ink-900"} ${ltr ? "text-start" : ""}`}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

function MenuButton({
  icon,
  label,
  onSelect,
}: {
  icon: ReactNode;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-start text-body2 font-medium text-ink-800 hover:bg-ink-100 [&>svg]:text-ink-500"
    >
      {icon}
      {label}
    </button>
  );
}

/** AR/EN switch: toggles the locale persisted by the i18n provider. */
function LocaleToggleButton() {
  const { locale, setLocale } = useLocale();
  const t = useT();
  return (
    <button
      type="button"
      onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
      aria-label={t("topbar.localeLabel")}
      lang={locale === "ar" ? "en" : "ar"}
      className="hidden h-9 items-center rounded-md px-2.5 text-body2 font-medium text-ink-700 transition-colors hover:bg-ink-100 hover:text-ink-900 sm:inline-flex"
    >
      {locale === "ar" ? "English" : "العربية"}
    </button>
  );
}

/** Compact / comfortable table rows; remembered on this device. */
function DensityMenuItem() {
  const density = useDensity();
  const t = useT();
  // The floor layout keeps roomy rows for touch; no compact switch there.
  if (useWorkspace().layout === "floor") return null;
  const compact = density === "compact";
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={compact}
      onClick={() => setDensity(compact ? "comfortable" : "compact")}
      className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-start text-body2 font-medium text-ink-800 hover:bg-ink-100"
    >
      <span className="text-ink-500">
        <RowsIcon size={16} />
      </span>
      <span className="flex-1">{t("topbar.compactRows")}</span>
      <span aria-hidden="true" className={`relative h-5 w-9 rounded-pill transition-colors ${compact ? "bg-primary" : "bg-ink-300"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-on-accent shadow-xs transition-all ${compact ? "start-[1.125rem]" : "start-0.5"}`} />
      </span>
    </button>
  );
}

const THEME_OPTIONS: readonly ThemePref[] = ["light", "dark", "system"];

/** Light / dark / follow the device; remembered on this device. */
function ThemeMenuItem() {
  const pref = useThemePref();
  const t = useT();
  return (
    <div className="px-3 py-2" role="group" aria-label={t("topbar.theme")}>
      <p className="mb-1.5 text-caption font-medium text-ink-500">{t("topbar.theme")}</p>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1">
        {THEME_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            role="menuitemradio"
            aria-checked={pref === option}
            onClick={() => setThemePref(option)}
            className={`rounded-md px-2 py-1 text-caption font-medium transition-colors ${
              pref === option ? "bg-surface text-ink-900 shadow-xs" : "text-ink-600 hover:text-ink-900"
            }`}
          >
            {t(`topbar.theme.${option}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The role's main action (e.g. "New order", "Pick & pack"), one click away. */
function PrimaryQuickAction() {
  const t = useT();
  const navigate = useNavigate();
  const workspace = useWorkspace();
  const { session } = useSession();
  const { pathname } = useLocation();
  const action = allowedQuickActions(workspace, session?.user.permissions ?? [])[0];
  if (action === undefined) return null;
  // The home screen and the action's own section already offer it.
  const section = action.to.split("/").slice(0, 2).join("/");
  if (pathname === "/" || (section !== "" && pathname.startsWith(section))) return null;
  return (
    <Button size="sm" className="hidden lg:inline-flex" onClick={() => void navigate(action.to)}>
      {t(action.labelKey)}
    </Button>
  );
}

/** The nav section and item for the current page (most specific match). */
function usePageContext(): { section: string; item: string } | null {
  const { pathname } = useLocation();
  let best: { section: string; item: string; length: number } | null = null;
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      const match = item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(`${item.to}/`);
      if (match && (!best || item.to.length > best.length)) {
        best = { section: section.labelKey, item: item.labelKey, length: item.to.length };
      }
    }
  }
  return best && best.section !== best.item ? { section: best.section, item: best.item } : null;
}
