import { useSession } from "./store";

/** Whether the signed-in person holds a permission (the API checks again). */
export function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

/** Whether the business works by the access policy approved on 2026-12-30. */
export function useApprovedPolicy(): boolean {
  const { session } = useSession();
  return session?.user.accessPolicy === "approved";
}
