import {
  exitsOf, FLOW_CALL_RESULTS, FLOW_ORDER_STATES, FLOW_PROBLEMS, FLOW_SHIPMENT_STATES, FLOW_TRIGGERS, MAX_CHOICES, MAX_RULES, MESSAGE_WORDS, QUESTIONS, STATUS_TARGETS, TICKET_TYPES, TRIGGER_EVENTS,
  type FlowGraph, type FlowNode, type FlowTrigger, type Question,
} from "@saturn/contracts";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { Button, Input, Select } from "../../../components/ui";
import type { OrderTag } from "../../../lib/api/order-tags";
import type { Offer } from "../../../lib/api/flows";
import { useT } from "../../../lib/i18n";
import { connect, disconnect, joinable, nextOf } from "./edit-graph";
import { CheckEditor } from "./RuleEditor";
import { exitText, startValue, stateText, summary, type Names } from "./words";

const UNITS = [{ key: "minutes", of: 1 }, { key: "hours", of: 60 }, { key: "days", of: 1440 }] as const;

function Minutes({ label, value, onChange }: { label: string; value: number | undefined; onChange: (minutes: number) => void }) {
  const t = useT();
  const unit = [...UNITS].reverse().find((u) => value && value % u.of === 0) ?? UNITS[0];
  return (
    <div className="grid grid-cols-2 items-end gap-2">
      <Input label={label} type="number" min={1} value={value ? value / unit.of : ""} onChange={(e) => onChange(Math.max(0, Math.round(Number(e.target.value))) * unit.of)} />
      <Select label={t("fl.unit")} value={unit.key} onChange={(e) => onChange(Math.round((value ?? 0) / unit.of) * UNITS.find((u) => u.key === e.target.value)!.of)}
        options={UNITS.map((u) => ({ value: u.key, label: t(`fl.unit.${u.key}`) }))} />
    </div>
  );
}

function Words({ label, value, onChange, max = 1000 }: { label: string; value: string | undefined; onChange: (text: string) => void; max?: number }) {
  const t = useT();
  const area = useRef<HTMLTextAreaElement>(null);
  const text = value ?? "";
  const put = (word: string) => {
    const el = area.current;
    const at = el ? el.selectionStart : text.length;
    onChange(`${text.slice(0, at)}{${word}}${text.slice(el ? el.selectionEnd : at)}`.slice(0, max));
    el?.focus();
  };
  return (
    <div className="space-y-1.5">
      <label className="block text-body2 font-semibold text-ink-800">
        {label}
        <textarea ref={area} rows={5} dir="auto" value={text} maxLength={max} onChange={(e) => onChange(e.target.value)}
          className="mt-1 w-full rounded-md border border-ink-400 bg-surface p-2.5 text-body2 font-normal text-ink-900 outline-none focus:border-primary focus:ring-4 focus:ring-primary/15" />
      </label>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t("fl.words")}>
        {MESSAGE_WORDS.map((w) => (
          <button key={w} type="button" onClick={() => put(w)} className="rounded-pill bg-ink-100 px-2 py-0.5 text-caption text-ink-700 hover:bg-primary-lightest hover:text-primary-dark">{t(`fl.word.${w}`)}</button>
        ))}
      </div>
    </div>
  );
}

const Note = ({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warning" }) => (
  <p className={`rounded-md p-2.5 text-caption ${tone === "warning" ? "bg-warning-light text-warning-dark" : "bg-info-light text-info-dark"}`}>{children}</p>
);

/** The settings of one step, and where each of its ways out leads. */
export function StepPanel({ graph, node, names, tags, offers, people, problems, readOnly, onConfig, onGraph, onRemove }: {
  graph: FlowGraph;
  node: FlowNode;
  names: Names;
  tags: OrderTag[];
  offers: Offer[];
  people: { userId: string; name: string | null }[];
  problems: string[];
  readOnly: boolean;
  onConfig: (config: FlowNode["config"]) => void;
  onGraph: (graph: FlowGraph) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const c = node.config;
  const set = (part: Partial<FlowNode["config"]>) => onConfig(Object.fromEntries(Object.entries({ ...c, ...part }).filter(([, v]) => v !== undefined)) as FlowNode["config"]);
  const person = (label: string, none: string) => (
    <Select label={label} value={c.userId ?? ""} onChange={(e) => set({ userId: e.target.value || undefined } as never)}
      options={[{ value: "", label: none }, ...people.map((p) => ({ value: p.userId, label: p.name ?? "—" }))]} />
  );
  const template = (
    <details className="rounded-md border border-ink-200 p-2.5" open={!!c.template}>
      <summary className="cursor-pointer text-body2 font-medium text-ink-800">{t("fl.template")}</summary>
      <div className="mt-2 space-y-2">
        <Input label={t("fl.template.name")} hint={t("fl.template.hint")} dir="ltr" value={c.template ?? ""} maxLength={512} onChange={(e) => set({ template: e.target.value.trim() || undefined } as never)} />
        <Input label={t("fl.template.params")} hint={t("fl.template.paramsHint")} dir="ltr" value={(c.params ?? []).join(" | ")}
          onChange={(e) => set({ params: e.target.value === "" ? undefined : e.target.value.split("|").map((p) => p.trimStart()) } as never)} />
      </div>
    </details>
  );

  let form: ReactNode = null;
  switch (node.kind) {
    case "trigger": {
      const type = c.type ?? "";
      const states: readonly string[] | null = type === "order_status" || type === "order_waiting" ? FLOW_ORDER_STATES : type === "shipment_status" ? FLOW_SHIPMENT_STATES
        : type === "call_result" ? FLOW_CALL_RESULTS : type === "problem_opened" ? FLOW_PROBLEMS : type === "ticket_opened" ? TICKET_TYPES : (c.type && TRIGGER_EVENTS[c.type]?.values) || null;
      const any = type !== "order_waiting" && !(c.type && TRIGGER_EVENTS[c.type]?.mustChoose);
      form = (
        <>
          <Select label={t("fl.trigger")} value={c.type ?? ""} onChange={(e) => onConfig({
            type: e.target.value as FlowTrigger, oncePerOrder: !["shipment_status", "call_released", "call_result", "manual", "order_edited", "ticket_opened", "return_status", "customer_waiting"].includes(e.target.value), ...(e.target.value === "order_waiting" ? { is: "validated", minutes: 1440 } : {}) })}
            options={FLOW_TRIGGERS.map((x) => ({ value: x, label: t(`fl.trigger.${x}`) }))} />
          {states ? (
            <Select label={t(any ? "fl.trigger.which" : "fl.trigger.is")} value={c.is ?? ""} onChange={(e) => set({ is: e.target.value || undefined } as never)}
              options={[...(any ? [{ value: "", label: t("fl.trigger.any") }] : []), ...states.map((s) => ({ value: s, label: startValue(type, s, t) }))]} />
          ) : null}
          {type === "order_waiting" ? <Minutes label={t("fl.trigger.for")} value={c.minutes} onChange={(minutes) => set({ minutes })} /> : null}
          {["order_waiting", "call_result", "payment_collected", "problem_opened", "manual", "call_opened", "call_assigned", "return_status", "refund_status", "payment_partial", "ticket_opened", "ticket_status", "customer_waiting"].includes(type) ? <Note>{t(`fl.trigger.${type}.hint`)}</Note> : null}
          {c.type === "order_created" ? <Input label={t("fl.trigger.channel")} hint={t("fl.trigger.channelHint")} dir="ltr" value={c.is ?? ""} maxLength={40} onChange={(e) => set({ is: e.target.value.trim() || undefined } as never)} /> : null}
          <label className="flex items-start gap-2 text-body2">
            <input type="checkbox" className="mt-1" checked={c.oncePerOrder !== false} onChange={(e) => set({ oncePerOrder: e.target.checked })} />
            <span>{t("fl.once")}<span className="block text-caption text-ink-600">{t("fl.onceHint")}</span></span>
          </label>
        </>
      );
      break;
    }
    case "message":
      form = (
        <>
          <Select label={t("fl.channel")} value={c.channel ?? "whatsapp"} onChange={(e) => onConfig(e.target.value === "sms" ? { text: c.text ?? "", channel: "sms", ...(c.marketing ? { marketing: true } : {}) } : { text: c.text ?? "", ...(c.marketing ? { marketing: true } : {}) })}
            options={[{ value: "whatsapp", label: "WhatsApp" }, { value: "sms", label: "SMS" }]} />
          <Words label={t("fl.text")} value={c.text} onChange={(text) => set({ text })} />
          {c.channel === "sms" ? null : (
            <>
              <Input label={t("fl.image")} hint={t("fl.imageHint")} dir="ltr" type="url" value={c.imageUrl ?? ""} maxLength={1000} onChange={(e) => set({ imageUrl: e.target.value.trim() || undefined } as never)} />
              {template}
              <Note>{t("fl.window")}</Note>
            </>
          )}
          <label className="flex items-start gap-2 text-body2">
            <input type="checkbox" className="mt-1" checked={c.marketing === true} onChange={(e) => set({ marketing: e.target.checked || undefined } as never)} />
            <span>{t("fl.marketing")}<span className="block text-caption text-ink-600">{t("fl.marketingHint")}</span></span>
          </label>
        </>
      );
      break;
    case "ask": {
      const choices = c.choices ?? [];
      const free = () => { let n = 1; while (choices.some((x) => x.id === `c${n}`)) n++; return `c${n}`; };
      form = (
        <>
          <Select label={t("fl.question")} value={c.question ?? ""} onChange={(e) => {
            const question = e.target.value as Question;
            onConfig({ text: c.text ?? "", minutes: c.minutes ?? 240, question, ...(question === "choices" ? { choices: [{ id: "c1", title: t("fl.yes"), means: "nothing" }, { id: "c2", title: t("fl.no"), means: "nothing" }] } : {}) });
          }} options={QUESTIONS.map((q) => ({ value: q, label: t(`fl.question.${q}`) }))} />
          {c.question && c.question !== "choices" ? <Note tone={c.question === "cancel_reason" ? "warning" : "info"}>{t(`fl.question.${c.question}.hint`)}</Note> : null}
          <Words label={t("fl.text")} value={c.text} onChange={(text) => set({ text })} />
          {c.question === "choices" ? (
            <div className="space-y-2">
              <p className="text-body2 font-semibold text-ink-800">{t("fl.choices")}</p>
              {choices.map((x, i) => (
                <div key={x.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                  <Input hideLabel label={t("fl.choice.n", { n: i + 1 })} dir="auto" value={x.title} maxLength={choices.length > 3 ? 24 : 20} onChange={(e) => set({ choices: choices.map((y) => (y.id === x.id ? { ...y, title: e.target.value } : y)) })} />
                  <Select hideLabel label={t("fl.choice.means")} value={x.means} onChange={(e) => set({ choices: choices.map((y) => (y.id === x.id ? { ...y, means: e.target.value as typeof x.means } : y)) })}
                    options={(["nothing", "confirm", "cancel"] as const).map((m) => ({ value: m, label: t(`fl.means.${m}`) }))} />
                  <Button size="sm" variant="danger-text" disabled={choices.length === 1} aria-label={t("fl.choice.remove", { n: i + 1 })} onClick={() => set({ choices: choices.filter((y) => y.id !== x.id) })}>×</Button>
                </div>
              ))}
              <Button size="sm" variant="outlined" disabled={choices.length >= MAX_CHOICES} onClick={() => set({ choices: [...choices, { id: free(), title: "", means: "nothing" }] })}>{t("fl.choice.add")}</Button>
              <p className="text-caption text-ink-600">{t("fl.choicesHint")}</p>
            </div>
          ) : null}
          <Minutes label={t("fl.answerWithin")} value={c.minutes} onChange={(minutes) => set({ minutes })} />
          {c.question === "choices" || c.question === "address" ? template : null}
          <Note>{t("fl.window")}</Note>
        </>
      );
      break;
    }
    case "upsell":
      form = (
        <>
          <Select label={t("fl.offer")} value={c.offerId ?? ""} onChange={(e) => set({ offerId: e.target.value })} options={offers.filter((o) => o.active || o.id === c.offerId).map((o) => ({ value: o.id, label: o.name }))} />
          <Link to="/automations?tab=offers" className="text-caption text-primary underline">{t("fl.offer.manage")}</Link>
          <Minutes label={t("fl.answerWithin")} value={c.minutes} onChange={(minutes) => set({ minutes })} />
          <Note>{t("fl.offer.note")}</Note>
        </>
      );
      break;
    case "notify_team": form = <><Words label={t("fl.text")} value={c.text} onChange={(text) => set({ text })} /><Note>{t("fl.team.note")}</Note></>; break;
    case "note": form = <><Words label={t("fl.note.text")} value={c.text} onChange={(text) => set({ text })} /><Note>{t("fl.note.note")}</Note></>; break;
    case "set_status":
      form = (
        <>
          <Select label={t("fl.to")} value={c.to ?? ""} onChange={(e) => set({ to: e.target.value })} options={STATUS_TARGETS.map((s) => ({ value: s, label: stateText(s, t) }))} />
          <Note tone={c.to === "cancelled" ? "warning" : "info"}>{t(c.to === "cancelled" ? "fl.to.cancelNote" : "fl.to.note")}</Note>
        </>
      );
      break;
    case "assign": form = <>{person(t("fl.assign.who"), t("fl.assign.least"))}<Note>{t("fl.assign.note")}</Note></>; break;
    case "tag": {
      const usable = tags.filter((x) => !x.archived || c.add?.includes(x.id) || c.remove?.includes(x.id));
      form = usable.length === 0 ? <Note>{t("fl.tag.none")}</Note> : (
        <ul className="divide-y divide-ink-200 rounded-md border border-ink-200">
          {usable.map((x) => {
            const now = c.add?.includes(x.id) ? "add" : c.remove?.includes(x.id) ? "remove" : "";
            return (
              <li key={x.id} className="grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-2 p-2">
                <span className="truncate text-body2" dir="auto">{x.name}</span>
                <Select hideLabel label={x.name} value={now} options={[{ value: "", label: t("fl.tag.leave") }, { value: "add", label: t("fl.tag.add") }, { value: "remove", label: t("fl.tag.remove") }]}
                  onChange={(e) => set({
                    add: [...(c.add ?? []).filter((y) => y !== x.id), ...(e.target.value === "add" ? [x.id] : [])],
                    remove: [...(c.remove ?? []).filter((y) => y !== x.id), ...(e.target.value === "remove" ? [x.id] : [])],
                  })} />
              </li>
            );
          })}
        </ul>
      );
      break;
    }
    case "issue":
      form = (
        <>
          <Input label={t("fl.issue.title")} dir="auto" value={c.title ?? ""} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
          <Words label={t("fl.issue.note")} value={c.text} onChange={(text) => set({ text: text || undefined } as never)} max={500} />
          <Input label={t("fl.issue.hours")} type="number" min={1} max={168} value={c.hours ?? ""} onChange={(e) => set({ hours: Math.round(Number(e.target.value)) })} />
          {person(t("fl.issue.owner"), t("fl.issue.nobody"))}
        </>
      );
      break;
    case "open_call": form = <Note>{t("fl.openCall.note")}</Note>; break;
    case "open_ticket":
      form = (
        <>
          <Select label={t("fl.ticket.type")} value={c.ticketType ?? ""} onChange={(e) => set({ ticketType: e.target.value })} options={TICKET_TYPES.map((x) => ({ value: x, label: t(`fl.ticket.${x}`) }))} />
          <Input label={t("fl.ticket.title")} dir="auto" value={c.title ?? ""} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
          <Words label={t("fl.ticket.text")} value={c.text} onChange={(text) => set({ text: text || undefined } as never)} max={500} />
          <Note>{t("fl.ticket.note")}</Note>
        </>
      );
      break;
    case "hand_over":
      form = (
        <>
          {person(t("fl.handOver.who"), t("fl.handOver.anyone"))}
          <Words label={t("fl.handOver.text")} value={c.text} onChange={(text) => set({ text: text || undefined } as never)} max={1000} />
          <Note>{t("fl.handOver.note")}</Note>
        </>
      );
      break;
    case "request_refund": form = <Note tone="warning">{t("fl.refund.note")}</Note>; break;
    case "ship": form = <Note tone="warning">{t("fl.ship.note")}</Note>; break;
    case "check": form = <CheckEditor match={c.match ?? "all"} rules={c.rules ?? []} groups={c.groups ?? []} max={MAX_RULES} onChange={({ match, rules, groups }) => set({ match, rules, groups: groups.length > 0 ? groups : undefined } as never)} />; break;
    case "check_address": form = <Note>{t("fl.address.note")}</Note>; break;
    case "wait": form = <><Minutes label={t("fl.wait")} value={c.minutes} onChange={(minutes) => set({ minutes })} /><Note>{t("fl.wait.note")}</Note></>; break;
  }

  const others = joinable(graph, node.id);
  return (
    <div className="space-y-4">
      {problems.length > 0 ? (
        <ul className="space-y-1 rounded-md bg-alert-light p-3 text-caption text-alert-dark" role="alert">
          {problems.map((p) => <li key={p}>{t(`fl.problem.${p}`)}</li>)}
        </ul>
      ) : null}
      <fieldset disabled={readOnly} className="min-w-0 space-y-4">{form}</fieldset>
      <fieldset disabled={readOnly} className="min-w-0 space-y-2 border-t border-ink-200 pt-4">
        <legend className="sr-only">{t("fl.exits")}</legend>
        <p className="text-body2 font-semibold text-ink-800">{t("fl.exits")}</p>
        {exitsOf(node).map((exit) => {
          const to = nextOf(graph, node.id, exit);
          const target = to ? graph.nodes.find((n) => n.id === to) : undefined;
          const options = target && !others.includes(target) ? [target, ...others] : others;
          return (
            <Select key={exit} label={exitText(node, exit, t)} value={to ?? ""} onChange={(e) => onGraph(e.target.value ? connect(graph, node.id, exit, e.target.value) : disconnect(graph, node.id, exit))}
              options={[{ value: "", label: t("fl.exits.end") }, ...options.map((n) => ({ value: n.id, label: `${t(`fl.step.${n.kind}`)}: ${summary(n, t, names).slice(0, 22)}` }))]} />
          );
        })}
        <p className="text-caption text-ink-600">{t("fl.exits.hint")}</p>
      </fieldset>
      {node.kind !== "trigger" && !readOnly ? <Button variant="danger-outlined" size="sm" onClick={onRemove}>{t("fl.remove")}</Button> : null}
    </div>
  );
}
