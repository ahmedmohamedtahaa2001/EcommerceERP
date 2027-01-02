import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { moduleId } from "./helpers/module-id";
import { describe, expect, it } from "vitest";

/**
 * Data-flow invariants from ROADMAP section 0, enforced per route module.
 *
 * Two kinds of rule:
 *  - Hard rules (must hold now): every mutating route calls the audit writer.
 *    Scans every `*routes*.ts` file, not just `routes.ts`, so the rule covers
 *    `orders/exception-routes.ts`, `stock/*-routes.ts`, and the webhook files.
 *  - Ratchets (known gaps, recorded in docs/plans/organization/findings.md):
 *    outbox events and idempotency keys. A module on the baseline may keep its
 *    gap. A module NOT on the baseline must satisfy the rule, so the gap list
 *    can only shrink. When a module is fixed, delete it from the baseline.
 */

const SRC_DIR = new URL("../src", import.meta.url).pathname;

const MUTATING = /\bapp\.(post|put|patch|delete)\(\s*\n?\s*"([^"]+)"/g;

/** Route registrations that cannot carry an authenticated actor, by design. */
const AUDIT_EXEMPT = new Set<string>([
  // Callable with an unknown or expired token by design: no actor to attribute.
  "auth/routes.ts:POST /v1/auth/logout",
  // Renews a session (Supabase sign-in, about hourly); sign-in itself is audited.
  "auth/routes.ts:POST /v1/auth/refresh",
  // Supabase backend: audited inside the `bootstrap_organization` RPC, in the
  // same transaction; no organization exists before the call.
  "supabase/routes.ts:POST /v1/auth/bootstrap",
  // A work-lock heartbeat only moves the lock's timestamp, every ~40s per
  // open item; starting, stopping and taking over a lock are audited.
  "work-locks/routes.ts:POST /v1/work-locks/heartbeat",
  // Compares scanned codes with the order and saves nothing; sealing is audited.
  "warehouse/routes.ts:POST /v1/warehouse/orders/:id/pack-check",
  // Moves the mark "somebody looked at this chat", as a list read does; not a decision.
  "conversations/routes.ts:POST /v1/conversations/:id/read",
  // A trial of a flow and a count of the orders a tag rule fits: both save nothing.
  "flows/routes.ts:POST /v1/flows/preview",
  "flows/routes.ts:POST /v1/tag-rules/try",
  // Deleting a business deletes its audit log with it; the service writes
  // the deletion to platform_audit_log, which outlives the business.
  "platform-admin/routes.ts:DELETE /v1/platform/stores/:id",
]);

/**
 * Hard-rule gap: a carrier webhook writes shipment events without an audit
 * entry. Fix by recording a system-actor audit entry (see the Bosta and
 * Shopify webhook routes for the pattern). Remove this line when fixed.
 */
const AUDIT_KNOWN_GAPS = new Set<string>([
  "shipments/webhook-routes.ts:POST /v1/webhooks/carriers/:carrier/:tenantId",
]);

/** Modules with mutations that do not emit an outbox event yet (ROADMAP P0-S2-T09). */
const OUTBOX_BASELINE = new Set<string>([
  // Its events are written by database triggers on conversations and their
  // messages (20270112000100), in the same transaction; tested in domain-events.
  "conversations/routes.ts",
  // Flow, offer and tag-rule settings are audited; what a run does to an order
  // goes through the order's own services, which emit their events.
  "flows/routes.ts",
  "roles/routes.ts",
  "orders/cancellation-routes.ts",
  // Console error reports are audited and logged; nothing consumes them as events.
  "client-errors/routes.ts",
  // A sync run is audited and stored in sync_runs; each step emits the events
  // for what it changes (imported orders, products), so the run needs none.
  "sync/routes.ts",
  // Retrying a stored webhook re-runs its handler, which emits whatever the
  // handler changes (an imported order, a shipment state); the retry itself is audited.
  "webhook-inbox/routes.ts",
  "api-keys/routes.ts",
  "auth/routes.ts",
  // Supabase backend bootstrap; emits once the Supabase outbox port lands.
  "supabase/routes.ts",
  // Switching deposits on or off is audited; the orders it changes are written to the audit log one by one.
  "payments/deposit-routes.ts",
  // Cost edits are audited; no consumer needs them as domain events yet.
  "finance/routes.ts",
  // Cart-recovery runs are audited and keep their own state per cart; no
  // downstream consumer needs them as domain events yet.
  "cart-recovery/routes.ts",
  // Confirmation outcomes move the order through the lifecycle, which records
  // order events; a dedicated confirmation event can come with real WhatsApp.
  "confirmations/routes.ts",
  // Work locks are short-lived coordination ("who is on this right now"),
  // audited when started, stopped or taken over; consoles hear about them
  // through the live change stream. Nothing downstream needs them as events.
  "work-locks/routes.ts",
  // Credential changes are audited (field names only, never values); nothing
  // downstream consumes them as events.
  "connections/routes.ts",
  // Quote changes are audited; accepting one creates the order, which emits its own events.
  "quotes/routes.ts",
  // Report settings and sends are audited; nothing consumes them as events.
  "digest/routes.ts",
  // Only the SLA settings change here (audited); the rest is read-only analytics.
  "fulfillment/routes.ts",
  // Rules changes and merges are audited; nothing consumes them as events yet.
  "customer-insights/routes.ts",
  // Ticket status and priority changes are audited; no consumer needs events yet.
  "support/routes.ts",
  // Recipe settings and runs are audited; each run is logged once per source event.
  "recipes/routes.ts",
  "automations/routes.ts",
  "bulk/routes.ts",
  "catalog/routes.ts",
  "cod/routes.ts",
  "company/routes.ts",
  "crm/routes.ts",
  "customers/routes.ts",
  "dlq/routes.ts",
  "inbox/routes.ts",
  "integrations/bosta/routes.ts",
  "integrations/connectors/routes.ts",
  "integrations/shopify/routes.ts",
  "inventory/cycle-count-routes.ts",
  "inventory/routes.ts",
  "kpis/routes.ts",
  "leads/routes.ts",
  "notifications/routes.ts",
  "orders/exception-routes.ts",
  "orders/routes.ts",
  "playbooks/routes.ts",
  "purchase-orders/routes.ts",
  "putaway/routes.ts",
  "receiving/routes.ts",
  "reconciliation/routes.ts",
  "returns/routes.ts",
  "risk/routes.ts",
  "sandbox/routes.ts",
  "settings/tenant-settings-routes.ts",
  "settlements/routes.ts",
  "shipments/routes.ts",
  "shipments/webhook-routes.ts",
  "stock/adjustment-routes.ts",
  "stock/reservation-routes.ts",
  "stock/routes.ts",
  "users/routes.ts",
  // Super-admin actions (create a business, change its store link, manage its
  // accounts) are audited in that business's log; nothing consumes them as events.
  "platform-admin/routes.ts",
  "warehouse/routes.ts",
  // Handover sheets say what left our hands; the order's own events come from
  // the courier's scan. Every step is audited; nothing consumes them as events.
  "warehouse/handover-routes.ts",
  // Money received from couriers is audited and changes no order or payment.
  "settlements/payout-routes.ts",
  "cash/routes.ts",
  // What is owed to suppliers: audited, and changes no stock, cost or order.
  "supplier-accounts/routes.ts",
  // Tags and saved views only help people find orders; audited, no consumer.
  "orders/tag-routes.ts",
  // Claims are a record a person follows; audited, and nothing consumes them.
  "returns/claim-routes.ts",
  "webhooks/routes.ts",
  // Manufacturing: every change is audited and nothing consumes manufacturing
  // events yet. Material receipts and issues (phase 2) are written straight
  // into the stock ledger in the same transaction, so inventory needs no
  // event. Costing (phase 5) adds the outbox events it will listen to.
  "engineering/routes.ts",
  "planning/routes.ts",
  "production/routes.ts",
  "materials/routes.ts",
  "cutting/routes.ts",
  "floor/routes.ts",
  "workforce/routes.ts",
  // The WhatsApp provider's settings and phone session: nothing in the business changes, the audit trail says who did it.
  "whatsapp/routes.ts",
]);

/** Modules with POST routes that do not reference idempotency keys yet. */
const IDEMPOTENCY_BASELINE = new Set<string>([
  // Every message, note and ticket carries a requestId that is unique in the
  // database; the other changes set a state, so a repeat finds it done.
  "conversations/routes.ts",
  // A repeated create makes one more draft that runs nothing; stop, retry and
  // the state changes are refused or find it done the second time.
  "flows/routes.ts",
  "roles/routes.ts",
  // Each step runs once from its state: a repeat is refused or finds it done.
  "orders/cancellation-routes.ts",
  // Retry is idempotent by its condition: only a failed or dead delivery is
  // reset, so a repeated request changes nothing and answers 404.
  "webhook-inbox/routes.ts",
  "api-keys/routes.ts",
  "auth/routes.ts",
  // Bootstrap is naturally idempotent: a repeat fails with already_in_organization.
  "supabase/routes.ts",
  // A cart-recovery run is idempotent by design: each reminder is claimed
  // with a conditional update, so a repeated or overlapping run sends nothing twice.
  "cart-recovery/routes.ts",
  // resolve/reply refuse a second answer ("already answered"); send is a
  // deliberate resend, so repeating it is the intended behaviour.
  "confirmations/routes.ts",
  // Idempotent by design: claiming an item you hold just renews it, and a
  // heartbeat or a repeated release changes nothing more.
  "work-locks/routes.ts",
  // Create fails on a duplicate (provider, label) with 409; PATCH and test are
  // naturally repeatable; the webhook dedupes by the confirmation's own state.
  "connections/routes.ts",
  // Super-admin POSTs refuse a repeat: a second store or account with the same
  // owner email is a 409, and a failed store creation is undone completely.
  "platform-admin/routes.ts",
  // Accept creates the order with a fixed key per quote (quote-<id>), so a repeat is a no-op;
  // send/lost/decide refuse a second transition. Creating a quote twice makes two drafts by design.
  "quotes/routes.ts",
  // A repeated merge fails safely: the duplicate no longer exists (404).
  "customer-insights/routes.ts",
  // Setting the same status or priority again is a no-op change.
  "support/routes.ts",
  // run-now is safe to repeat: recipe_runs is unique per (recipe, source event).
  "recipes/routes.ts",
  // Settings PUT is idempotent; send-now intentionally sends again.
  "digest/routes.ts",
  "automations/routes.ts",
  "bulk/routes.ts",
  "catalog/routes.ts",
  "cod/routes.ts",
  "crm/routes.ts",
  "customers/routes.ts",
  "dlq/routes.ts",
  "inbox/routes.ts",
  "integrations/bosta/routes.ts",
  "integrations/connectors/routes.ts",
  "integrations/shopify/routes.ts",
  "inventory/cycle-count-routes.ts",
  "inventory/routes.ts",
  "kpis/routes.ts",
  "leads/routes.ts",
  "notifications/routes.ts",
  "orders/exception-routes.ts",
  "playbooks/routes.ts",
  "purchase-orders/routes.ts",
  "putaway/routes.ts",
  "receiving/routes.ts",
  "reconciliation/routes.ts",
  "returns/routes.ts",
  "risk/routes.ts",
  "sandbox/routes.ts",
  "settlements/routes.ts",
  "shipments/routes.ts",
  "shipments/webhook-routes.ts",
  "stock/adjustment-routes.ts",
  "stock/reservation-routes.ts",
  "stock/routes.ts",
  "users/routes.ts",
  "warehouse/routes.ts",
  "webhooks/routes.ts",
  // Manufacturing setup refuses a repeat: a second work center, operation or
  // material with the same code is a 409; a second new version while a draft
  // is open is a 409 (mfg-draft-exists); activate/archive refuse a version
  // that has already moved on.
  "engineering/routes.ts",
  // Demand from an order refuses a repeat (409 mfg-demand-exists); cancel
  // refuses demand that is no longer open.
  "planning/routes.ts",
  // Cutting: a marker with the same code is a 409; a lay is cut once (a
  // repeat is refused with mfg-lay-not-planned); planning a lay twice on
  // purpose makes a second lay.
  "cutting/routes.ts",
  // Floor: receive and record take a request key (the repeat returns the
  // first answer); a decided bundle isn't waiting any more, so a repeated
  // settle is refused.
  "floor/routes.ts",
  // Workforce: lines, workers and shifts have unique codes (a repeat is a
  // 409); a line or work center can have one open stoppage (a repeat is
  // mfg-downtime-open) and an ended one can't end again; a repeated
  // handover note only adds the same note twice.
  "workforce/routes.ts",
  // Handover sheets: a parcel is on one sheet at a time (a unique index), so a
  // repeated scan answers "already here"; closing or voiding again returns the
  // sheet as it is. A second open sheet is empty and harmless.
  "warehouse/handover-routes.ts",
  // WhatsApp: looking, starting and stopping the phone session twice ends the same. Sending is not here.
  "whatsapp/routes.ts",
]);

function collectRouteFiles(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      collectRouteFiles(path, files);
    } else if (/routes.*\.ts$/.test(name)) {
      files.push(path);
    }
  }
  return files;
}

interface RouteModule {
  id: string;
  mutating: string[];
  posts: string[];
  auditCalls: number;
  outboxCalls: number;
  mentionsIdempotency: boolean;
  source: string;
}

function readModules(): RouteModule[] {
  return collectRouteFiles(SRC_DIR).map((file) => {
    const source = readFileSync(file, "utf8");
    const id = moduleId(SRC_DIR, file);
    const routes = [...source.matchAll(MUTATING)].map((m) => ({
      method: (m[1] ?? "").toUpperCase(),
      url: m[2] ?? "",
    }));
    return {
      id,
      mutating: routes
        .map((r) => `${id}:${r.method} ${r.url}`),
      posts: routes
        .filter((r) => r.method === "POST")
        .map((r) => `${id}:POST ${r.url}`),
      auditCalls: (source.match(/\brecordAudit\s*\(/g) ?? []).length,
      outboxCalls: (source.match(/\bappendOutboxEvent\s*\(/g) ?? []).length,
      mentionsIdempotency: /idempotency/i.test(source),
      source,
    };
  });
}

describe("data-flow invariants", () => {
  const modules = readModules();

  it("every mutating route calls the audit writer", () => {
    const failures: string[] = [];
    for (const mod of modules) {
      const unexempt = mod.mutating.filter(
        (route) =>
          !AUDIT_EXEMPT.has(route) && !AUDIT_KNOWN_GAPS.has(route),
      );
      if (unexempt.length > mod.auditCalls) {
        failures.push(
          `${mod.id}: ${unexempt
            .map((r) => r.slice(mod.id.length + 1))
            .join(", ")} mutate without a recordAudit call`,
        );
      }
    }
    expect(failures).toEqual([]);
  });

  it("audit known-gap list only names routes that still exist", () => {
    const live = new Set(modules.flatMap((m) => m.mutating));
    const stale = [...AUDIT_KNOWN_GAPS].filter((route) => !live.has(route));
    expect(stale).toEqual([]);
  });

  it("outbox ratchet: modules without outbox events are on the baseline", () => {
    const newGaps = modules
      .filter((m) => m.mutating.length > 0 && m.outboxCalls === 0)
      .map((m) => m.id)
      .filter((id) => !OUTBOX_BASELINE.has(id));
    expect(newGaps).toEqual([]);
  });

  it("outbox baseline shrinks: listed modules really lack outbox events", () => {
    const fixed = [...OUTBOX_BASELINE].filter((id) => {
      const mod = modules.find((m) => m.id === id);
      return mod !== undefined && mod.outboxCalls > 0;
    });
    expect(fixed).toEqual([]);
  });

  it("idempotency ratchet: POST modules without idempotency are on the baseline", () => {
    const newGaps = modules
      .filter((m) => m.posts.length > 0 && !m.mentionsIdempotency)
      .map((m) => m.id)
      .filter((id) => !IDEMPOTENCY_BASELINE.has(id));
    expect(newGaps).toEqual([]);
  });

  it("idempotency baseline shrinks: listed modules really lack idempotency", () => {
    const fixed = [...IDEMPOTENCY_BASELINE].filter((id) => {
      const mod = modules.find((m) => m.id === id);
      return mod !== undefined && mod.mentionsIdempotency;
    });
    expect(fixed).toEqual([]);
  });
});
