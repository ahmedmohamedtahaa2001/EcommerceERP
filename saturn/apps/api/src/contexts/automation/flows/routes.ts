import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, principalCan, requirePermission, requirePrincipal, userCan, type RequestAuthenticator } from "../../platform/auth/context";
import { ForbiddenError } from "../../platform/auth/errors";
import type { OfferService } from "./offers";
import type { FlowService, RunFilter, Starter } from "./service";
import type { TagRuleService } from "./tag-rules";
import type { FlowWhy } from "./why";

/**
 * Automation flows, offers and tag rules. Whoever manages the settings draws
 * them; whoever reads orders sees what they did; whoever changes orders may
 * stop a run or try it again. The runs themselves go on in the background.
 */
export function registerFlowRoutes(
  app: FastifyInstance,
  options: { flows: FlowService; why: FlowWhy; /** A run was started by hand: carry it out now. */ started?: (tenantId: string) => void; offers: OfferService; tagRules: TagRuleService; canReach: (tenantId: string) => Promise<boolean>; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { flows, why, offers, tagRules, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const act = { preHandler: requirePermission(requestAuth, "orders:write") };
  const who = (r: FastifyRequest) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(r));
    return { tenantId, userId: actor.kind === "user" ? actor.id : null };
  };
  const sight = (r: FastifyRequest) => { const p = requirePrincipal(r); return { customers: principalCan(p, "customers:read"), refunds: principalCan(p, "refunds:read") }; };
  const starter = (r: FastifyRequest): Starter => {
    const p = requirePrincipal(r);
    // The same people who may move a customer to another caller on the calls page.
    return { ship: principalCan(p, "shipments:write"), assign: p.kind === "user" && (userCan(p.user, "users:write") || userCan(p.user, "orders:approve_cancel")) };
  };
  const mayGoOn = async (r: FastifyRequest, version: unknown): Promise<void> => {
    const may = starter(r);
    if (may.ship && may.assign) return;
    const ahead = await flows.ahead(who(r).tenantId, id(r), version);
    if (ahead.ships && !may.ship) throw new ForbiddenError("This flow can create a parcel. Only someone who may create parcels can let it go on.");
    if (ahead.assigns && !may.assign) throw new ForbiddenError("This flow gives the call to somebody. Only someone who leads the callers can let it go on.");
  };
  const id = (r: FastifyRequest) => (r.params as { id: string }).id;
  const body = (r: FastifyRequest) => (r.body ?? {}) as Record<string, unknown>;

  app.get("/v1/flows", read, async (request) => {
    const { tenantId } = who(request);
    return { flows: await flows.list(tenantId), customersReachable: await options.canReach(tenantId) };
  });
  app.get("/v1/flows/startable", read, async (request) => {
    const may = starter(request);
    return { flows: (await flows.startable(who(request).tenantId)).filter((f) => (may.ship || !f.ships) && (may.assign || !f.assigns)) };
  });
  app.get("/v1/flows/:id", read, async (request) => {
    const version = Number((request.query as { version?: string }).version);
    return flows.get(who(request).tenantId, id(request), Number.isInteger(version) && version > 0 ? version : undefined);
  });

  app.post("/v1/flows", manage, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const flow = await flows.create(tenantId, userId, body(request));
    await recordAudit(request, audit, { action: "flow.created", objectType: "flow", objectId: flow.id, after: { name: flow.name } });
    reply.status(201);
    return flow;
  });
  app.put("/v1/flows/:id", manage, async (request) => {
    const { tenantId, userId } = who(request);
    const flow = await flows.save(tenantId, userId, id(request), body(request));
    await recordAudit(request, audit, { action: "flow.saved", objectType: "flow", objectId: flow.id, after: { name: flow.name, version: flow.latestVersion } });
    return flow;
  });
  app.post("/v1/flows/:id/publish", manage, async (request) => {
    const { tenantId, userId } = who(request);
    const flow = await flows.publish(tenantId, userId, id(request), body(request).version);
    await recordAudit(request, audit, { action: "flow.published", objectType: "flow", objectId: flow.id, after: { name: flow.name, version: flow.liveVersion } });
    return flow;
  });
  app.post("/v1/flows/:id/resume", manage, async (request) => {
    const { tenantId, userId } = who(request);
    const flow = await flows.resume(tenantId, userId, id(request));
    await recordAudit(request, audit, { action: "flow.resumed", objectType: "flow", objectId: flow.id, before: { status: "paused" }, after: { status: flow.status, version: flow.liveVersion } });
    return flow;
  });
  const status = (to: "paused" | "archived" | "draft") => async (request: FastifyRequest) => {
    const { before, flow } = await flows.setStatus(who(request).tenantId, id(request), to);
    return { flow, entry: { action: `flow.${to === "draft" ? "restored" : to}`, objectType: "flow", objectId: flow.id, before: { status: before }, after: { status: flow.status } } };
  };
  app.post("/v1/flows/:id/pause", manage, async (request) => {
    const { flow, entry } = await status("paused")(request);
    await recordAudit(request, audit, entry);
    return flow;
  });
  app.post("/v1/flows/:id/archive", manage, async (request) => {
    const { flow, entry } = await status("archived")(request);
    await recordAudit(request, audit, entry);
    return flow;
  });
  app.post("/v1/flows/:id/restore", manage, async (request) => {
    const { flow, entry } = await status("draft")(request);
    await recordAudit(request, audit, entry);
    return flow;
  });
  app.post("/v1/flows/:id/duplicate", manage, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const flow = await flows.duplicate(tenantId, userId, id(request));
    await recordAudit(request, audit, { action: "flow.created", objectType: "flow", objectId: flow.id, after: { name: flow.name, copyOf: id(request) } });
    reply.status(201);
    return flow;
  });
  app.post("/v1/flows/:id/stop-runs", manage, async (request) => {
    const stopped = await flows.stop(who(request).tenantId, { flowId: id(request) });
    await recordAudit(request, audit, { action: "flow.runs_stopped", objectType: "flow", objectId: id(request), after: { stopped } });
    return { stopped };
  });
  // Whoever may change the order may start a flow for it. Parcels and moving a caller's customer need the same right as by hand;
  // the other steps change what this person may change anyway, or ask somebody.
  app.post("/v1/flows/:id/start", act, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const run = await flows.start(tenantId, userId, id(request), body(request), starter(request));
    await recordAudit(request, audit, { action: "flow_run.started", objectType: "flow_run", objectId: run.runId, after: { flowId: id(request), orderId: run.orderId, version: run.version, repeated: run.repeated } });
    options.started?.(tenantId);
    reply.status(run.repeated ? 200 : 201);
    return run;
  });
  // Changes nothing: it only walks the drawing.
  app.post("/v1/flows/preview", manage, async (request) => flows.preview(who(request).tenantId, body(request)));

  // What happened in the business and what the flows made of it. Ids, states and codes only.
  app.get("/v1/events", read, async (request) => why.events(who(request).tenantId, sight(request), request.query as Record<string, unknown>));
  app.get("/v1/events/:id", read, async (request) => why.event(who(request).tenantId, sight(request), id(request)));

  app.get("/v1/flow-runs", read, async (request) => {
    const page = await flows.runs(who(request).tenantId, request.query as RunFilter);
    // The provider's own words can name the customer's number; the code says enough.
    return principalCan(requirePrincipal(request), "customers:read") ? page : { ...page, runs: page.runs.map((r) => ({ ...r, errorDetail: null })) };
  });
  app.get("/v1/flow-runs/stats", read, async (request) => {
    const days = Number((request.query as { days?: string }).days ?? 7);
    return flows.stats(who(request).tenantId, Number.isInteger(days) ? Math.min(90, Math.max(1, days)) : 7);
  });
  app.post("/v1/flow-runs/handled", act, async (request) => {
    const { tenantId, userId } = who(request);
    const result = await flows.handled(tenantId, userId, body(request).ids);
    if (result.handled.length > 0) await recordAudit(request, audit, { action: "flow_run.handled", objectType: "flow_run", objectId: result.handled.length === 1 ? result.handled[0]! : null, after: { runs: result.handled } });
    return { handled: result.handled.length, left: result.left };
  });
  app.get("/v1/flow-runs/:id", read, async (request) => {
    const found = await flows.run(who(request).tenantId, id(request));
    // Going on from here can make a parcel or move a call, and this person may not: no buttons that would be refused.
    const may = starter(request);
    const lacks = async (version: "same" | "live") => {
      if (may.ship && may.assign) return false;
      const ahead = await flows.ahead(who(request).tenantId, id(request), version);
      return (ahead.ships && !may.ship) || (ahead.assigns && !may.assign);
    };
    const run = { ...found, needsMoreRights: await lacks("same"), liveNeedsMoreRights: found.liveVersion !== null && (await lacks("live")) };
    if (principalCan(requirePrincipal(request), "customers:read")) return run;
    // What was written holds the customer's name and address, and their own words.
    return { ...run, errorDetail: null, steps: run.steps.map(({ output, ...s }) => ({ ...s, errorDetail: null, deliveryProblem: null, output: Object.fromEntries(Object.entries(output).filter(([k]) => !["text", "values", "answer", "problem"].includes(k))) })) };
  });
  app.post("/v1/flow-runs/:id/stop", act, async (request) => {
    const stopped = await flows.stop(who(request).tenantId, { runId: id(request) });
    await recordAudit(request, audit, { action: "flow_run.stopped", objectType: "flow_run", objectId: id(request) });
    return { stopped };
  });
  app.post("/v1/flow-runs/:id/retry", act, async (request) => {
    const input = body(request);
    // Whoever may not make parcels can't have a flow make one for them.
    await mayGoOn(request, input.version);
    const result = await flows.retry(who(request).tenantId, id(request), input);
    await recordAudit(request, audit, { action: "flow_run.retried", objectType: "flow_run", objectId: id(request), after: { ...result, mayRepeat: input.mayRepeat === true } });
    return result;
  });

  app.post("/v1/flow-runs/:id/settle", act, async (request) => {
    const { outcome } = body(request);
    // "It arrived" lets the flow go on, so it needs what "try again" needs.
    if (outcome === "arrived") await mayGoOn(request, "same");
    const result = await flows.settle(who(request).tenantId, id(request), outcome, who(request).userId);
    await recordAudit(request, audit, { action: "flow_run.settled", objectType: "flow_run", objectId: id(request), before: { code: result.before }, after: { outcome, nodeId: result.nodeId } });
    return result;
  });

  app.get("/v1/upsell-offers", read, async (request) => ({ offers: await offers.list(who(request).tenantId) }));
  app.get("/v1/upsell-offers/:id/answers", read, async (request) => ({ answers: await offers.answers(who(request).tenantId, id(request)) }));
  app.post("/v1/upsell-offers", manage, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const { offer } = await offers.save(tenantId, userId, null, request.body);
    await recordAudit(request, audit, { action: "upsell_offer.created", objectType: "upsell_offer", objectId: offer.id, after: { name: offer.name, sku: offer.sku, priceMinor: offer.priceMinor } });
    reply.status(201);
    return offer;
  });
  app.put("/v1/upsell-offers/:id", manage, async (request) => {
    const { tenantId, userId } = who(request);
    const { before, offer } = await offers.save(tenantId, userId, id(request), request.body);
    const kept = (o: typeof offer) => ({ name: o.name, sku: o.sku, priceMinor: o.priceMinor, active: o.active });
    await recordAudit(request, audit, { action: "upsell_offer.changed", objectType: "upsell_offer", objectId: offer.id, before: before ? kept(before) : null, after: kept(offer) });
    return offer;
  });

  app.get("/v1/tag-rules", read, async (request) => {
    const { tenantId } = who(request);
    return { rules: await tagRules.list(tenantId), settings: await tagRules.settings(tenantId) };
  });
  app.put("/v1/tag-rules/settings", manage, async (request) => {
    const before = await tagRules.settings(who(request).tenantId);
    const settings = await tagRules.saveSettings(who(request).tenantId, request.body);
    await recordAudit(request, audit, { action: "tag_rules.settings_changed", objectType: "settings", objectId: null, before, after: settings });
    return settings;
  });
  app.post("/v1/tag-rules/try", manage, async (request) => tagRules.tryOut(who(request).tenantId, request.body));
  app.post("/v1/tag-rules", manage, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const { rule } = await tagRules.save(tenantId, userId, null, request.body);
    await recordAudit(request, audit, { action: "tag_rule.created", objectType: "tag_rule", objectId: rule.id, after: rule });
    reply.status(201);
    return rule;
  });
  app.put("/v1/tag-rules/:id", manage, async (request) => {
    const { tenantId, userId } = who(request);
    const { before, rule } = await tagRules.save(tenantId, userId, id(request), request.body);
    await recordAudit(request, audit, { action: "tag_rule.changed", objectType: "tag_rule", objectId: rule.id, before, after: rule });
    return rule;
  });
  app.delete("/v1/tag-rules/:id", manage, async (request) => {
    const rule = await tagRules.remove(who(request).tenantId, id(request));
    await recordAudit(request, audit, { action: "tag_rule.deleted", objectType: "tag_rule", objectId: rule.id, before: rule });
    return { ok: true };
  });
}
