import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listExceptions } from "../lib/api/orders";
import type { ReactNode } from "react";

import { Avatar } from "../components/ui/Avatar";
import { Badge } from "../components/ui/Badge";
import { IconButton } from "../components/ui/IconButton";
import { SearchBar } from "../components/ui/SearchBar";
import { useQueryClient } from "@tanstack/react-query";

import { logout, useSession } from "../lib/auth/store";
import { useLocale, useT } from "../lib/i18n";
import { setDensity, useDensity } from "../lib/ui-prefs/density";
import { allowedQuickActions } from "../lib/workspace/role-workspace";
import { useWorkspace } from "../lib/workspace/useWorkspace";
import { Button } from "../components/ui/Button";
import { BellIcon, ChevronDownIcon, LogOutIcon, SettingsIcon } from "./icons";

export interface TopbarProps {
  onToggleSidebar: () => void;
}

/** Global topbar: sidebar toggle, search, AR/EN switch, bell, user menu. */
export function Topbar({ onToggleSidebar }: TopbarProps) {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const canSeeOrders =
    session?.user.permissions?.includes("orders:read") ?? false;
  const openExceptions = useQuery({
    queryKey: ["exceptions", "open"],
    queryFn: () => listExceptions({ status: "open" }),
    enabled: canSeeOrders,
    refetchInterval: 60_000,
  });
  const openCount = openExceptions.data?.exceptions.length ?? 0;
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

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-ink-200 bg-surface/85 px-4 backdrop-blur-md">
      <IconButton aria-label={t("action.toggleMenu")} onClick={onToggleSidebar}>
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M3 6h18M3 12h18M3 18h18" />
        </svg>
      </IconButton>

      <SearchBar
        value={search}
        onChange={setSearch}
        onSubmit={(value) => {
          const term = value.trim();
          if (term === "") return;
          void navigate(`/orders?q=${encodeURIComponent(term)}`);
          setSearch("");
        }}
        placeholder={t("topbar.searchPlaceholder")}
        className="hidden max-w-md flex-1 md:block"
      />
      <button
        type="button"
        onClick={() =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true }))
        }
        className="hidden items-center gap-1.5 rounded-md border border-ink-300 bg-surface px-2 py-1 text-caption font-semibold text-ink-600 shadow-xs hover:bg-ink-100 lg:inline-flex"
        title={t("topbar.jumpTo")}
      >
        {t("topbar.jumpTo")}
        <kbd className="rounded border border-ink-300 bg-ink-100 px-1 font-sans text-[11px] text-ink-700">
          {navigator.platform.toLowerCase().includes("mac") ? "⌘K" : "Ctrl K"}
        </kbd>
      </button>

      <div className="ms-auto flex items-center gap-1">
        <PrimaryQuickAction />
        <DensityToggleButton />
        <LocaleToggleButton />

        <div className="relative">
          <IconButton
            aria-label={t("topbar.notifications")}
            onClick={() => void navigate("/exceptions")}
          >
            <BellIcon />
          </IconButton>
          {openCount > 0 ? (
            <Badge
              title={t("nav.exceptions")}
              className="absolute -top-0.5 end-0.5"
            >
              {openCount}
            </Badge>
          ) : null}
        </div>

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            className="flex items-center gap-2 rounded-pill py-1 ps-1 pe-2 hover:bg-ink-100"
          >
            <Avatar name={displayName} size="sm" />
            <span className="hidden min-w-0 flex-col items-start leading-tight lg:flex">
              <span className="text-body2 font-semibold text-ink-800">
                {displayName}
              </span>
              {store !== null ? (
                <span dir="ltr" className="max-w-[14rem] truncate text-caption text-ink-600">
                  {store.shopDomain}
                </span>
              ) : workspace !== null ? (
                <span className="max-w-[14rem] truncate text-caption text-ink-600">
                  {workspace.businessName}
                </span>
              ) : null}
            </span>
            <ChevronDownIcon size={16} />
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute end-0 top-full z-40 mt-2 w-72 rounded-lg bg-surface p-1.5 shadow-md"
            >
              <dl className="flex flex-col gap-2 border-b border-ink-200 px-3 pt-2 pb-3 text-body2">
                <AccountRow label={t("topbar.account.signedInAs")} value={user?.email ?? ""} ltr />
                {workspace !== null ? (
                  <>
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
                  </>
                ) : null}
              </dl>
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
      className="flex w-full items-center gap-2 rounded px-3 py-2 text-start text-body2 font-semibold text-ink-800 hover:bg-ink-100"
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
      className="hidden h-10 items-center rounded-pill border border-ink-300 px-3 text-body2 font-bold text-ink-700 hover:bg-ink-100 sm:inline-flex"
    >
      {locale === "ar" ? "EN" : "ع"}
    </button>
  );
}

/** Compact / comfortable table rows; remembered on this device. */
function DensityToggleButton() {
  const density = useDensity();
  const t = useT();
  // The floor layout keeps roomy rows for touch; no compact switch there.
  if (useWorkspace().layout === "floor") return null;
  const compact = density === "compact";
  return (
    <IconButton
      aria-label={t("topbar.compactRows")}
      aria-pressed={compact}
      title={t("topbar.compactRows")}
      onClick={() => setDensity(compact ? "comfortable" : "compact")}
      className={`hidden sm:inline-flex ${compact ? "bg-primary-lightest" : ""}`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        {compact ? <path d="M4 7h16M4 11h16M4 15h16M4 19h16" /> : <path d="M4 6h16M4 12h16M4 18h16" />}
      </svg>
    </IconButton>
  );
}

/** The role's main action (e.g. "New order", "Pick & pack"), one click away. */
function PrimaryQuickAction() {
  const t = useT();
  const navigate = useNavigate();
  const workspace = useWorkspace();
  const { session } = useSession();
  const action = allowedQuickActions(workspace, session?.user.permissions ?? [])[0];
  if (action === undefined) return null;
  return (
    <Button size="sm" className="me-1 hidden sm:inline-flex" onClick={() => void navigate(action.to)}>
      {t(action.labelKey)}
    </Button>
  );
}
