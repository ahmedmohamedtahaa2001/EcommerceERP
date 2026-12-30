import { useT } from "../../lib/i18n";

/** What a change gives and takes, right by right. `all_locations` is a role's reach, not a right. */
export function RightsChange({ added, removed }: { added: string[]; removed: string[] }) {
  const t = useT();
  if (added.length + removed.length === 0) return <p>{t("roles.sameRights")}</p>;
  return (
    <div className="space-y-3">
      {([["added", added], ["removed", removed]] as const).map(([kind, rights]) => rights.length > 0 ? (
        <div key={kind}>
          <p className={`font-semibold ${kind === "added" ? "text-success" : "text-alert"}`}>{t(`roles.${kind}`)}</p>
          <ul className="list-disc ps-5">{rights.map((r) => <li key={r}>{t(`right.${r}`)}</li>)}</ul>
        </div>
      ) : null)}
    </div>
  );
}
