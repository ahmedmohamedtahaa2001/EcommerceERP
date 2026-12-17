import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";

import { useDialog } from "../components/ui/useDialog";

import { useSession } from "../lib/auth/store";
import { useT } from "../lib/i18n";
import { navSectionsFor, visibleNavSections, workspaceNavSections } from "./nav-model";
import { allowedQuickActions } from "../lib/workspace/role-workspace";
import { useWorkspace } from "../lib/workspace/useWorkspace";

interface Command {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

/** Arabic/English-insensitive match: case, أ/إ/آ → ا, ة → ه, ى → ي. */
const fold = (s: string) =>
  s.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").trim();

/**
 * ⌘K / Ctrl+K command palette (Bosla comparison): jump to any page you're
 * allowed to see, run a quick action, or search orders by number, name or
 * phone — from anywhere, without the mouse.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Mounted only while open, so the query and highlight start fresh each time.
  return open ? <CommandPaletteBody onClose={() => setOpen(false)} /> : null;
}

function CommandPaletteBody({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const workspace = useWorkspace();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  // Focus the search box, trap Tab, close on Esc, restore focus, inert background.
  useDialog(true, onClose, panelRef, inputRef);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => {
      onClose();
      void navigate(to);
    };
    // Same order as the menu: the role's "My work" pages first.
    const pages = workspaceNavSections(
      visibleNavSections(navSectionsFor(session?.user.platformAdmin), permissions),
      workspace.focus,
    ).flatMap((section) =>
      section.items.map((item) => ({
        id: `page:${item.to}`,
        label: t(item.labelKey),
        hint: t(section.labelKey),
        run: go(item.to),
      })),
    );
    // The role's quick actions first, in its priority order.
    const actions: Command[] = allowedQuickActions(workspace, permissions).map((action) => ({
      id: `action:${action.id}`,
      label: t(action.labelKey),
      hint: t("cmd.action"),
      run: go(action.to),
    }));
    return [...actions, ...pages];
  }, [permissions, navigate, t, onClose, workspace, session?.user.platformAdmin]);

  const term = fold(query);
  const results = useMemo(() => {
    const matched = term === "" ? [...commands] : commands.filter((c) => fold(c.label).includes(term) || fold(c.hint).includes(term));
    if (query.trim() !== "" && permissions.includes("orders:read")) {
      // An order number or a phone goes straight to the order search.
      const looksLikeOrder = /^[#+\d\s-]+$/.test(query.trim());
      matched[looksLikeOrder ? "unshift" : "push"]({
        id: "search-orders",
        label: t("cmd.searchOrders", { q: query.trim() }),
        hint: t("cmd.search"),
        run: () => {
          onClose();
          void navigate(`/orders?q=${encodeURIComponent(query.trim())}`);
        },
      });
    }
    return matched.slice(0, 12);
  }, [commands, term, query, permissions, navigate, t, onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-start justify-center bg-ink-900/30 px-4 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={panelRef} role="dialog" aria-modal="true" aria-label={t("cmd.title")} className="w-full max-w-xl animate-pop overflow-hidden rounded-lg border border-ink-200 bg-surface shadow-lg">
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded="true"
          aria-controls="cmd-results"
          aria-activedescendant={results[active] ? `cmd-${active}` : undefined}
          placeholder={t("cmd.placeholder")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              results[active]?.run();
            }
          }}
          className="h-14 w-full border-b border-ink-200 bg-surface px-5 text-body1 text-ink-900 outline-none placeholder:text-ink-500"
        />
        <ul id="cmd-results" role="listbox" className="max-h-96 overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <li className="px-4 py-3 text-body2 text-ink-500">{t("cmd.none")}</li>
          ) : (
            results.map((c, i) => (
              <li
                key={c.id}
                id={`cmd-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={c.run}
                className={`flex cursor-pointer items-center justify-between gap-3 rounded-md px-3.5 py-2 text-body2 ${
                  i === active ? "bg-primary-lightest text-primary-dark" : "text-ink-800"
                }`}
              >
                <span>{c.label}</span>
                <span className={`text-caption ${i === active ? "text-primary" : "text-ink-500"}`}>{c.hint}</span>
              </li>
            ))
          )}
        </ul>
        <div className="border-t border-ink-200 bg-ink-100/50 px-5 py-2 text-caption text-ink-600">{t("cmd.footer")}</div>
      </div>
    </div>,
    document.body,
  );
}
