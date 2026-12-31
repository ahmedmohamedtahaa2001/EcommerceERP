import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { deliveryReports } from "../src/contexts/integration/connections/message-log";
import { inboundWhatsAppTexts, inboundWithoutNumber, OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { graphUrl, META_API_VERSION, META_API_VERSION_ENDS, metaVersionNotice } from "../src/contexts/integration/connections/meta-api";
import type { ConnectionService } from "../src/contexts/integration/connections/service";

const hook = (value: object) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", ...value } }] }] });

describe("Meta's interface", () => {
  it("has one version, written in one place", () => {
    expect(META_API_VERSION).toBe("v25.0");
    expect(graphUrl("10/9", "messages")).toBe("https://graph.facebook.com/v25.0/10%2F9/messages");
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith(".ts") ? [join(dir, f.name)] : []));
    const naming = files(join(__dirname, "../src")).filter((f) => readFileSync(f, "utf8").includes("graph.facebook.com"));
    expect(naming.map((f) => f.split("/").at(-1))).toEqual(["meta-api.ts"]);
  });

  it("warns 60 days before the version ends", () => {
    const at = (days: number) => new Date(Date.parse(META_API_VERSION_ENDS) + days * 86_400_000);
    expect(metaVersionNotice(at(-61))).toBeNull();
    expect(metaVersionNotice(at(-59))).toBe("ending");
    expect(metaVersionNotice(at(1))).toBe("ended");
  });

  it("reads delivery reports with and without the fields newer versions leave out", () => {
    const reports = deliveryReports(hook({ statuses: [
      { id: "a", status: "delivered", timestamp: "1", recipient_id: "201", conversation: { id: "c", origin: { type: "utility" } }, pricing: { billable: true } },
      { id: "b", status: "read", timestamp: "2", recipient_user_id: "EG.1", pricing: { pricing_model: "PMP" } },
      { id: "c", status: "failed", recipient_id: "201", errors: [{ code: 132018, title: "x", error_data: { details: "Wrong value" } }] },
      { id: "d", status: "played" }, { status: "sent" },
    ] }));
    expect(reports).toEqual([
      { messageId: "a", status: "delivered", errorCode: null, errorDetail: null },
      { messageId: "b", status: "read", errorCode: null, errorDetail: null },
      { messageId: "c", status: "failed", errorCode: "132018", errorDetail: "Wrong value" },
    ]);
  });

  it("tells a message without a number apart from one with, and from WhatsApp's own notes", () => {
    const body = hook({ messages: [
      { from: "201001112222", from_user_id: "EG.9", id: "m1", type: "text", text: { body: "1" } },
      { from_user_id: "EG.1", id: "m2", type: "text", text: { body: "hello" } },
      { from: "", from_user_id: "EG.2", id: "m3", type: "interactive", interactive: { button_reply: { id: "cod_cancel", title: "x" } } },
      { id: "m4", type: "system", system: { type: "user_changed_user_id" } }, null, 5,
    ] });
    expect(inboundWhatsAppTexts(body).map((m) => m.messageId)).toEqual(["m1"]);
    expect(inboundWithoutNumber(body)).toEqual([{ messageId: "m2", userId: "EG.1", text: "hello" }, { messageId: "m3", userId: "EG.2", text: null }]);
    for (const junk of [null, undefined, 3, "x", {}, { entry: 5 }, { entry: [null, { changes: [null] }] }]) {
      expect(inboundWithoutNumber(junk)).toEqual([]);
      expect(inboundWhatsAppTexts(junk)).toEqual([]);
    }
  });

  // The shapes Meta documents; none of them may be repeated by itself after "uncertain".
  it.each([
    [400, { error: { code: 132018, message: "Template parameter" } }, "refused"],
    [400, { error: { code: 132000, message: "Parameter count" } }, "refused"],
    [404, { error: { code: 132001, message: "No template" } }, "account"],
    [401, { error: { code: 190, message: "Expired" } }, "account"],
    [429, { error: { code: 130429, message: "Rate" } }, "temporary"],
    [400, { error: { code: 131056, message: "Pair rate" } }, "temporary"],
    [502, null, "uncertain"],
    [200, null, "uncertain"],
    [200, { messages: [] }, "uncertain"],
  ])("HTTP %s %j is %s", async (status, answer, failure) => {
    const connections = {
      credentialsFor: async (_: string, p: string) => (p === "whatsapp_cloud" ? { connectionId: "c", config: { phone_number_id: "1" }, secrets: { access_token: "t0ken-value" } } : null),
      reportFailure: async () => undefined,
    } as unknown as ConnectionService;
    const messenger = new OrgMessenger(connections, async () => new Response(answer === null ? "<html>" : JSON.stringify(answer), { status }));
    await expect(messenger.send("org", { to: "+201001112222", body: "x", purpose: "transactional" })).rejects.toMatchObject({ failure });
  });
});
