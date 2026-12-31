import { flowField, FLOW_FIELDS, MAX_GROUPS, operatorNeedsValue, OPERATORS, ruleProblem, type FlowRule, type FlowRuleGroup } from "@saturn/contracts";

import { Button, Input, Select } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { optionText } from "./words";

type Match = "all" | "any";

/** ١٨ is 18, also with an Arabic decimal point. */
const latinDigits = (text: string) => text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace("٫", ".");

/** The conditions of a check: single ones, and groups that count as one ("A and (B or C)"). */
export function CheckEditor({ match, rules, groups, max, onChange }: {
  match: Match;
  rules: FlowRule[];
  groups: FlowRuleGroup[];
  max: number;
  onChange: (next: { match: Match; rules: FlowRule[]; groups: FlowRuleGroup[] }) => void;
}) {
  const t = useT();
  const left = max - rules.length - groups.reduce((n, g) => n + g.rules.length, 0);
  return (
    <div className="space-y-4">
      <RuleEditor match={match} rules={rules} max={rules.length + left} mayBeEmpty={groups.length > 0} inFlow onChange={(m, r) => onChange({ match: m, rules: r, groups })} />
      {groups.map((g, i) => (
        <section key={i} aria-label={t("fl.group.n", { n: i + 1 })} className="space-y-3 rounded-lg border-2 border-dashed border-ink-300 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-body2 font-semibold text-ink-800">{t(match === "any" ? "fl.or" : "fl.and")} · {t("fl.group.n", { n: i + 1 })}</h3>
            <Button size="sm" variant="danger-text" disabled={rules.length === 0 && groups.length === 1} onClick={() => onChange({ match, rules, groups: groups.filter((_, j) => j !== i) })}>{t("fl.group.remove")}</Button>
          </div>
          <RuleEditor match={g.match} rules={g.rules} max={g.rules.length + left} inFlow onChange={(m, r) => onChange({ match, rules, groups: groups.map((x, j) => (j === i ? { match: m, rules: r } : x)) })} />
        </section>
      ))}
      <Button size="sm" variant="outlined" disabled={groups.length >= MAX_GROUPS || left < 1} onClick={() => onChange({ match, rules, groups: [...groups, { match: match === "any" ? "all" : "any", rules: [{ field: "total", op: "gte", value: "" }] }] })}>{t("fl.group.add")}</Button>
      <p className="text-caption text-ink-600">{t("fl.rule.unknown")}</p>
    </div>
  );
}

/** One list of conditions, also of a tag rule. */
export function RuleEditor({ match, rules, max, disabled = false, mayBeEmpty = false, inFlow = false, onChange }: {
  match: Match;
  rules: FlowRule[];
  max: number;
  disabled?: boolean;
  mayBeEmpty?: boolean;
  /** Tag rules follow changes of the order, so they can't look at the clock or at calls. */
  inFlow?: boolean;
  onChange: (match: "all" | "any", rules: FlowRule[]) => void;
}) {
  const t = useT();
  const set = (i: number, rule: FlowRule) => onChange(match, rules.map((r, j) => (j === i ? rule : r)));
  const choose = (i: number, field: string) => {
    const type = flowField(field)!;
    set(i, { field, op: type.type === "number" ? "gte" : OPERATORS[type.type][0]!, value: type.type === "yesno" ? "yes" : type.options?.[0] ?? "" });
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <Select label={t("fl.match")} value={match} onChange={(e) => onChange(e.target.value as "all" | "any", rules)}
        options={[{ value: "all", label: t("fl.match.all") }, { value: "any", label: t("fl.match.any") }]} />
      {rules.map((rule, i) => {
        const field = flowField(rule.field);
        const several = rule.op === "in" || rule.op === "not_in";
        return (
          <div key={i} className="space-y-2 rounded-lg border border-ink-200 bg-surface-subtle p-3">
            <div className="flex items-end gap-2">
              <Select label={t("fl.rule.n", { n: i + 1 })} value={rule.field} onChange={(e) => choose(i, e.target.value)}
                options={FLOW_FIELDS.filter((f) => inFlow || !f.flowsOnly).map((f) => ({ value: f.key, label: t(`fl.field.${f.key}`) }))} />
              <Button variant="danger-text" size="sm" disabled={rules.length === 1 && !mayBeEmpty} aria-label={t("fl.rule.remove", { n: i + 1 })} onClick={() => onChange(match, rules.filter((_, j) => j !== i))}>×</Button>
            </div>
            {field?.type === "yesno" ? (
              <Select hideLabel label={t("fl.rule.value")} value={rule.value} onChange={(e) => set(i, { ...rule, value: e.target.value })} options={[{ value: "yes", label: t("fl.yes") }, { value: "no", label: t("fl.no") }]} />
            ) : field ? (
              <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2">
                <Select hideLabel label={t("fl.rule.op")} value={rule.op} onChange={(e) => set(i, { ...rule, op: e.target.value })} options={OPERATORS[field.type].map((op) => ({ value: op, label: t(`fl.op.${op}`) }))} />
                {!operatorNeedsValue(rule.op) ? <span /> : field.options && !several ? (
                  <Select hideLabel label={t("fl.rule.value")} value={rule.value} onChange={(e) => set(i, { ...rule, value: e.target.value })} options={field.options.map((o) => ({ value: o, label: optionText(field.key, o, t) }))} />
                ) : field.options ? (
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-ink-300 bg-surface p-2">
                    {field.options.map((o) => {
                      const chosen = rule.value.split(",").map((v) => v.trim()).filter(Boolean);
                      return (
                        <label key={o} className="flex items-center gap-2 text-caption">
                          <input type="checkbox" checked={chosen.includes(o)} onChange={(e) => set(i, { ...rule, value: (e.target.checked ? [...chosen, o] : chosen.filter((v) => v !== o)).join(", ") })} />
                          {optionText(field.key, o, t)}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <Input hideLabel label={t("fl.rule.value")} value={rule.value} dir="auto" inputMode={field.type === "number" ? "decimal" : undefined} placeholder={several ? t("fl.rule.list") : undefined}
                    maxLength={500} onChange={(e) => set(i, { ...rule, value: field.type === "number" ? latinDigits(e.target.value) : e.target.value })} />
                )}
              </div>
            ) : null}
            {ruleProblem(rule) ? <p className="text-caption text-alert-dark">{t("fl.problem.rule")}</p> : null}
          </div>
        );
      })}
      <Button size="sm" variant="outlined" disabled={rules.length >= max} onClick={() => onChange(match, [...rules, { field: "total", op: "gte", value: "" }])}>{t("fl.rule.add")}</Button>
    </fieldset>
  );
}
