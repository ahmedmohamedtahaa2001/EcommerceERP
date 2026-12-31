import { exitsOf, type FlowGraph, type FlowNode } from "@saturn/contracts";

/**
 * Arranges a flow by itself, top to bottom: a step in the middle above its
 * ways out. A step that several ways lead to is drawn once; the others show
 * where they go. Ways with nothing drawn under them share one short list, so
 * the drawing stays narrow enough to read. Pure.
 */
export const NODE_W = 248;
export const NODE_H = 92;
export const GAP_X = 24;
export const GAP_Y = 104;
/** The label of a way out that leads on. */
export const SLOT_W = 160;
/** The list of ways with nothing drawn under them. */
export const LIST_W = 248;
export const ROW_H = 34;
/** From a step down to its first label. */
export const LABEL_Y = 40;

export interface PlacedNode { node: FlowNode; x: number; y: number }
export interface PlacedExit {
  from: string;
  exit: string;
  /** Where the way begins, and where its end is drawn. */
  x1: number; y1: number; x2: number; y2: number;
  /** `step`: goes to a drawn step; `join`: to one drawn elsewhere; `open`: nothing follows. */
  kind: "step" | "join" | "open";
  to?: string;
  /** Its place in the list, for `join` and `open`. */
  row: number;
}
export interface Layout { nodes: PlacedNode[]; exits: PlacedExit[]; width: number; height: number }

interface Branch {
  node: FlowNode;
  width: number;
  children: { exit: string; branch: Branch }[];
  list: { exit: string; join?: string }[];
}

const spread = (b: Branch): number => {
  const widths = [...b.children.map((c) => c.branch.width), ...(b.list.length > 0 ? [LIST_W] : [])];
  return widths.reduce((sum, w) => sum + w, 0) + GAP_X * (widths.length - 1);
};

export function layoutFlow(graph: FlowGraph): Layout {
  const start = graph.nodes.find((n) => n.kind === "trigger");
  if (!start) return { nodes: [], exits: [], width: 0, height: 0 };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const placed = new Set<string>();

  const measure = (node: FlowNode): Branch => {
    placed.add(node.id);
    const b: Branch = { node, width: 0, children: [], list: [] };
    for (const exit of exitsOf(node)) {
      const to = graph.edges.find((e) => e.from === node.id && e.exit === exit)?.to;
      const next = to ? byId.get(to) : undefined;
      if (!next) b.list.push({ exit });
      else if (placed.has(next.id)) b.list.push({ exit, join: next.id });
      else b.children.push({ exit, branch: measure(next) });
    }
    b.width = Math.max(NODE_W, spread(b));
    return b;
  };

  const out: Layout = { nodes: [], exits: [], width: 0, height: 0 };
  const place = (b: Branch, left: number, y: number) => {
    const middle = left + b.width / 2;
    out.nodes.push({ node: b.node, x: middle - NODE_W / 2, y });
    let x = middle - spread(b) / 2;
    const y1 = y + NODE_H;
    for (const c of b.children) {
      out.exits.push({ from: b.node.id, exit: c.exit, x1: middle, y1, x2: x + c.branch.width / 2, y2: y1 + GAP_Y, kind: "step", to: c.branch.node.id, row: 0 });
      place(c.branch, x, y1 + GAP_Y);
      x += c.branch.width + GAP_X;
    }
    b.list.forEach((l, row) => {
      out.exits.push({ from: b.node.id, exit: l.exit, x1: middle, y1, x2: x + LIST_W / 2, y2: y1 + LABEL_Y, row, ...(l.join ? { kind: "join" as const, to: l.join } : { kind: "open" as const }) });
    });
    out.height = Math.max(out.height, y1 + LABEL_Y + ROW_H * b.list.length);
  };
  const root = measure(start);
  place(root, 0, 0);
  out.width = root.width;
  return out;
}
