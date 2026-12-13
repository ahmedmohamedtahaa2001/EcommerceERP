import { useEffect } from "react";

import { useSession } from "../auth/store";
import { workspaceFor, type RoleWorkspace } from "./role-workspace";

/** The signed-in person's workspace (home, "My work", quick actions, layout). */
export function useWorkspace(): RoleWorkspace {
  const { session } = useSession();
  // A platform administrator has no business role: today's console.
  return workspaceFor(session?.user.platformAdmin ? null : session?.user.role);
}

/**
 * Puts the layout on <html> (`data-layout`), so dialogs and drawers that
 * portal into <body> follow it too. Removed again when the shell unmounts
 * (sign-out), so the login page is never in floor layout.
 */
export function useApplyWorkspaceLayout(workspace: RoleWorkspace): void {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.layout = workspace.layout;
    return () => {
      delete root.dataset.layout;
    };
  }, [workspace.layout]);
}
