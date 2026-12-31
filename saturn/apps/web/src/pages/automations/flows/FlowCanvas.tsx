import type { FlowGraph, FlowNode } from "@saturn/contracts";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

import { HUE } from "../../../components/ui";
import { formatPercent } from "../../../lib/format";
import { useLocale, useT } from "../../../lib/i18n";
import { LABEL_Y, layoutFlow, LIST_W, NODE_H, NODE_W, ROW_H, SLOT_W } from "./layout";
import { StepIcon } from "./StepIcon";
import { exitText, STEP_HUE, summary, type Names } from "./words";

export type NodeMark = "done" | "failed" | "waiting" | "off";
const MARK: Record<NodeMark, string> = {
  done: "ring-2 ring-success", failed: "ring-2 ring-alert", waiting: "ring-2 ring-warning animate-pulse motion-reduce:animate-none", off: "opacity-45",
};
const PAD = 32;

/**
 * The flow as a drawing that arranges itself. Every step and every "+" is a
 * real button, so it works from the keyboard, and it mirrors for Arabic.
 */
export function FlowCanvas({ graph, names, selected, onSelect, onAdd, problems, marks, exitsTaken }: {
  graph: FlowGraph;
  names: Names;
  selected?: string | null | undefined;
  onSelect: (id: string) => void;
  /** Absent: only to look at. */
  onAdd?: ((from: string, exit: string) => void) | undefined;
  problems?: ReadonlySet<string> | undefined;
  /** What happened to each step, for a run or a preview. */
  marks?: ReadonlyMap<string, NodeMark> | undefined;
  exitsTaken?: ReadonlySet<string> | undefined;
}) {
  const t = useT();
  const rtl = useLocale().locale === "ar";
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const layout = useMemo(() => layoutFlow(graph), [graph]);
  const [w, h] = [layout.width + PAD * 2, layout.height + PAD * 2];
  /** Reading direction: the first answer is where reading starts. */
  const left = (x: number, width: number) => (rtl ? w - PAD - x - width : x + PAD);
  const nodeOf = (id: string): FlowNode => graph.nodes.find((n) => n.id === id)!;

  const centre = useCallback((scale: number) => {
    const el = box.current;
    if (el) requestAnimationFrame(() => el.scrollTo({ left: (w * scale - el.clientWidth) / 2 }));
  }, [w]);
  const fit = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const scale = Math.min(1, Math.max(0.6, Math.min(el.clientWidth / w, el.clientHeight / h)));
    setZoom(scale);
    centre(scale);
  }, [w, h, centre]);
  // Once, when the drawing first appears: later changes keep the person's view.
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current || layout.nodes.length === 0) return;
    shown.current = true;
    fit();
  }, [layout, fit]);
  const step = (by: number) => setZoom((z) => Math.min(1.5, Math.max(0.35, Math.round((z + by) * 100) / 100)));

  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || (e.target as HTMLElement).closest("button")) return;
    const el = box.current!;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) box.current!.scrollTo({ left: d.left - (e.clientX - d.x), top: d.top - (e.clientY - d.y) });
  };

  return (
    <div className="relative h-full min-h-[24rem] overflow-hidden rounded-lg border border-ink-200 bg-surface-subtle">
      <div ref={box} dir="ltr" role="group" aria-label={t("fl.canvas")} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        className="absolute inset-0 cursor-grab overflow-auto bg-[radial-gradient(rgb(var(--color-ink-300))_1px,transparent_1px)] [background-size:22px_22px] active:cursor-grabbing">
        <div className="mx-auto" style={{ width: w * zoom, height: h * zoom }}>
          <div className="relative origin-top-left" style={{ width: w, height: h, transform: `scale(${zoom})` }}>
            <svg width={w} height={h} className="pointer-events-none absolute inset-0" aria-hidden="true">
              {layout.exits.filter((e) => e.row === 0).map((e) => {
                const [x1, x2] = [left(e.x1, 0), left(e.x2, 0)];
                const [y1, y2] = [e.y1 + PAD, e.y2 + PAD];
                const taken = e.kind === "step" ? exitsTaken?.has(`${e.from} ${e.exit}`) : false;
                return (
                  <path key={`${e.from} ${e.exit}`} d={`M${x1} ${y1} C${x1} ${y1 + 32}, ${x2} ${y1 + 8}, ${x2} ${y1 + LABEL_Y} L${x2} ${y2}`} fill="none" strokeWidth={taken ? 3 : 2}
                    strokeDasharray={e.kind === "step" ? undefined : "4 5"} className={taken ? "stroke-success" : "stroke-ink-400"} />
                );
              })}
            </svg>
            {layout.exits.map((e) => {
              const node = nodeOf(e.from);
              const label = e.exit === "next" ? null : exitText(node, e.exit, t);
              const plus = onAdd ? (
                <button type="button" onClick={() => onAdd(e.from, e.exit)} aria-label={t("fl.addAfter", { step: t(`fl.step.${node.kind}`), exit: label ?? "" })}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 border-primary bg-surface text-primary shadow-sm transition-transform hover:scale-110 hover:bg-primary hover:text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                  <span aria-hidden="true" className="text-[18px] leading-none">+</span>
                </button>
              ) : null;
              const taken = exitsTaken?.has(`${e.from} ${e.exit}`) ? "border-success" : "border-ink-300";
              if (e.kind === "step") {
                return (
                  <div key={`${e.from} ${e.exit}`} dir={rtl ? "rtl" : "ltr"} className="absolute flex flex-col items-center gap-1" style={{ left: left(e.x2 - SLOT_W / 2, SLOT_W), top: e.y1 + PAD + LABEL_Y - 12, width: SLOT_W }}>
                    {label ? <span className={`max-w-full truncate rounded-pill border bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-800 shadow-xs ${taken}`} title={label}>{label}</span> : null}
                    {plus}
                  </div>
                );
              }
              return (
                <div key={`${e.from} ${e.exit}`} dir={rtl ? "rtl" : "ltr"} className="absolute flex items-center justify-center gap-1.5" style={{ left: left(e.x2 - LIST_W / 2, LIST_W), top: e.y2 + PAD + e.row * ROW_H, width: LIST_W, height: ROW_H }}>
                  {label ? <span className={`min-w-0 truncate rounded-pill border bg-surface px-2.5 py-0.5 text-caption text-ink-700 ${taken}`} title={label}>{label}</span> : null}
                  {e.kind === "join" ? (
                    <button type="button" onClick={() => onSelect(e.to!)} className="min-w-0 shrink-0 truncate rounded-pill bg-info-light px-2 py-0.5 text-caption text-info-dark hover:underline">
                      {t("fl.goesTo", { step: t(`fl.step.${nodeOf(e.to!).kind}`) })}
                    </button>
                  ) : plus ?? <span className="text-caption text-ink-500">{t("fl.end")}</span>}
                </div>
              );
            })}
            {layout.nodes.map(({ node, x, y }) => {
              const hue = HUE[STEP_HUE[node.kind]];
              const mark = marks?.get(node.id);
              const bad = problems?.has(node.id) ?? false;
              const line = summary(node, t, names);
              return (
                <button key={node.id} type="button" onClick={() => onSelect(node.id)} dir={rtl ? "rtl" : "ltr"} aria-pressed={selected === node.id}
                  aria-label={`${t(`fl.step.${node.kind}`)}: ${line}${bad ? ` (${t("fl.needsWork")})` : ""}`}
                  className={`absolute flex items-start gap-3 rounded-lg border-2 bg-surface p-3 text-start shadow-sm transition-[box-shadow,border-color,opacity] duration-200 hover:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    selected === node.id ? hue.border : bad ? "border-alert/70" : "border-ink-200"} ${mark ? MARK[mark] : ""}`}
                  style={{ left: left(x, NODE_W), top: y + PAD, width: NODE_W, height: NODE_H }}>
                  <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${hue.tint} ${hue.text}`}><StepIcon kind={node.kind} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-body2 font-semibold text-ink-900">{t(`fl.step.${node.kind}`)}{bad ? <span className="h-2 w-2 rounded-full bg-alert" /> : null}</span>
                    <span className="mt-0.5 line-clamp-2 break-words text-caption text-ink-600" dir="auto">{line}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="absolute bottom-3 end-3 flex items-center gap-1 rounded-lg border border-ink-200 bg-surface p-1 text-body2 shadow-sm">
        <button type="button" aria-label={t("fl.zoomOut")} onClick={() => step(-0.15)} className="h-7 w-7 rounded hover:bg-ink-100">−</button>
        <span className="w-11 text-center text-caption tabular-nums text-ink-600">{formatPercent(zoom)}</span>
        <button type="button" aria-label={t("fl.zoomIn")} onClick={() => step(0.15)} className="h-7 w-7 rounded hover:bg-ink-100">+</button>
        <button type="button" onClick={fit} className="h-7 rounded px-2 text-caption hover:bg-ink-100">{t("fl.fit")}</button>
      </div>
    </div>
  );
}
