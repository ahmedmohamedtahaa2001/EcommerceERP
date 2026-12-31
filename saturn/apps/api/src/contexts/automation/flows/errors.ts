export class FlowError extends Error {
  /** Which steps it is about, for the screen: "step:problem,step:problem". */
  readonly problemParams?: { steps: string };
  constructor(message: string, readonly statusCode: 403 | 404 | 409 | 422, readonly code: string, problems?: { nodeId?: string; code: string }[]) {
    super(message);
    this.name = "FlowError";
    if (problems) this.problemParams = { steps: problems.slice(0, 10).map((p) => `${p.nodeId ?? ""}:${p.code}`).join(",").slice(0, 500) };
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidOr404 = (id: string, what: string): string => {
  if (!UUID.test(id)) throw new FlowError(`${what} not found.`, 404, "flow-missing");
  return id;
};
