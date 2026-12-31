import { exitsOf, type FlowGraph, type FlowNode, type FlowStepKind } from "@saturn/contracts";

/** Changes to a flow's drawing. Pure: each returns a new drawing. */

export const nextOf = (graph: FlowGraph, from: string, exit: string): string | undefined =>
  graph.edges.find((e) => e.from === from && e.exit === exit)?.to;

/** Whether two drawings say the same; the order their settings are written in doesn't count. */
export const sameGraph = (a: FlowGraph, b: FlowGraph): boolean => canonical(a) === canonical(b);
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v));

/** Everything that comes after a step, itself included. */
export function reachable(graph: FlowGraph, from: string): Set<string> {
  const seen = new Set([from]);
  for (const id of seen) for (const e of graph.edges) if (e.from === id) seen.add(e.to);
  return seen;
}

const prune = (graph: FlowGraph): FlowGraph => {
  const start = graph.nodes.find((n) => n.kind === "trigger");
  if (!start) return graph;
  const kept = reachable(graph, start.id);
  return { ...graph, nodes: graph.nodes.filter((n) => kept.has(n.id)), edges: graph.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
};

function freeId(graph: FlowGraph): string {
  let n = graph.nodes.length;
  while (graph.nodes.some((x) => x.id === `s${n}`)) n++;
  return `s${n}`;
}

/** A new step on this way out. What came after it now comes after the new step's first way out. */
export function addStep(graph: FlowGraph, from: string, exit: string, kind: FlowStepKind, config: FlowNode["config"] = {}): { graph: FlowGraph; id: string } {
  const id = freeId(graph);
  const node: FlowNode = { id, kind, config };
  const after = nextOf(graph, from, exit);
  const edges = graph.edges.filter((e) => !(e.from === from && e.exit === exit));
  edges.push({ from, exit, to: id });
  if (after) edges.push({ from: id, exit: exitsOf(node)[0]!, to: after });
  return { graph: { ...graph, nodes: [...graph.nodes, node], edges }, id };
}

/** Leads a way out to a step that is already there. */
export function connect(graph: FlowGraph, from: string, exit: string, to: string): FlowGraph {
  return prune({ ...graph, edges: [...graph.edges.filter((e) => !(e.from === from && e.exit === exit)), { from, exit, to }] });
}

export function disconnect(graph: FlowGraph, from: string, exit: string): FlowGraph {
  return prune({ ...graph, edges: graph.edges.filter((e) => !(e.from === from && e.exit === exit)) });
}

/** Steps a way out may lead to without making a circle. */
export function joinable(graph: FlowGraph, from: string): FlowNode[] {
  return graph.nodes.filter((n) => n.kind !== "trigger" && !reachable(graph, n.id).has(from));
}

/** Takes a step out. What followed its first used way out moves up; the rest of its branches go with it. */
export function removeStep(graph: FlowGraph, id: string): FlowGraph {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node || node.kind === "trigger") return graph;
  const heir = exitsOf(node).map((x) => nextOf(graph, id, x)).find((x) => x !== undefined);
  const edges = graph.edges.filter((e) => e.from !== id).flatMap((e) => (e.to !== id ? [e] : heir ? [{ ...e, to: heir }] : []));
  return prune({ ...graph, nodes: graph.nodes.filter((n) => n.id !== id), edges });
}

/** How many other steps would disappear with it. */
export const lostWith = (graph: FlowGraph, id: string): number => graph.nodes.length - removeStep(graph, id).nodes.length - 1;

/** New settings of a step. A way out it no longer has takes its branch with it. */
export function setConfig(graph: FlowGraph, id: string, config: FlowNode["config"]): FlowGraph {
  const nodes = graph.nodes.map((n) => (n.id === id ? { ...n, config } : n));
  const exits = new Set(exitsOf(nodes.find((n) => n.id === id)!));
  return prune({ ...graph, nodes, edges: graph.edges.filter((e) => e.from !== id || exits.has(e.exit)) });
}
