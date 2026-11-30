import { useT } from "../../lib/i18n";
import { formatRelative } from "../../lib/format";
import type { WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { Button, Tag } from "../ui";

function LockIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

/** "🔒 Sara is working on this" for a list row; nothing when the item is free. */
export function WorkLockBadge({ locks, id }: { locks: WorkLocks; id: string }) {
  const t = useT();
  const lock = locks.lockOf(id);
  if (!lock) return null;
  if (locks.isMine(id)) {
    return <Tag tone="success"><LockIcon />{t("lock.mine")}</Tag>;
  }
  return (
    <Tag tone="warning" title={t("lock.byOtherSince", { name: lock.userName, since: formatRelative(lock.startedAt) })}>
      <LockIcon />{t("lock.byOther", { name: lock.userName })}
    </Tag>
  );
}

/**
 * Who is working on an item, with the matching action: "Start working" when
 * it's free, "Done" when it's yours, "Take over" (managers) when it's someone
 * else's. `showStart` is off where opening the item already starts work.
 */
export function WorkLockControl({
  locks,
  id,
  showStart = true,
  disabled = false,
}: {
  locks: WorkLocks;
  id: string;
  showStart?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const other = locks.lockedByOther(id);
  if (other) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="warning" title={t("lock.blocked")}>
          <LockIcon />{t("lock.byOtherSince", { name: other.userName, since: formatRelative(other.startedAt) })}
        </Tag>
        {locks.canTakeOver ? (
          <Button size="sm" variant="text" onClick={() => void locks.takeOver(id)}>{t("lock.takeOver")}</Button>
        ) : null}
      </div>
    );
  }
  if (locks.isMine(id)) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="success"><LockIcon />{t("lock.mine")}</Tag>
        {showStart ? (
          <Button size="sm" variant="text" onClick={() => locks.release(id)}>{t("lock.stop")}</Button>
        ) : null}
      </div>
    );
  }
  return showStart ? (
    <Button size="sm" variant="outlined" disabled={disabled} onClick={() => void locks.claim(id)}>
      <LockIcon />{t("lock.start")}
    </Button>
  ) : null;
}
