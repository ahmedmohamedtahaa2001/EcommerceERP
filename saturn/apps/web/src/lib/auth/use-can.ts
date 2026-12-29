import { useSession } from "./store";

/** Whether the signed-in person holds a permission (the API checks again). */
export function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}
