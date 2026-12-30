import { useRef } from "react";

/**
 * One key per press of a button. The same content keeps its key until it is
 * known to be saved, so trying again after a lost connection repeats the
 * request instead of doing the work twice.
 */
export function useRequestKey() {
  const ref = useRef<{ body: string; key: string } | null>(null);
  return {
    keyFor(content: unknown): string {
      const body = JSON.stringify(content);
      if (ref.current?.body !== body) ref.current = { body, key: crypto.randomUUID() };
      return ref.current.key;
    },
    saved(): void {
      ref.current = null;
    },
  };
}
