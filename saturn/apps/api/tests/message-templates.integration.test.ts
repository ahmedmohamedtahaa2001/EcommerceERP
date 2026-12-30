import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { TemplateRegistry, type TemplateUse } from "../src/contexts/integration/connections/templates";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-00000000e301";
const pool = new OperixPool({ connectionString: databaseUrl });
const db = new Client({ connectionString: databaseUrl });

const body = (n: number) => [{ type: "BODY", text: Array.from({ length: n }, (_, i) => `{{${i + 1}}}`).join(" ") }];
const one = (name: string, status = "APPROVED", n = 3) => ({ name, language: "ar", status, category: "UTILITY", components: body(n) });

/** An invented Meta: nothing here leaves the machine. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the list of WhatsApp templates", () => {
  let owner = "", sales = "";
  let account: string | null = "waba-1";
  let connected = true;
  let answers: Response[] = [];
  const asked: { url: string; method: string }[] = [];
  const uses: TemplateUse[] = [{ place: "recipe:order_shipped", name: "shipped", values: 3, on: true }];
  const registry = new TemplateRegistry({
    pool,
    connections: {
      credentialsFor: async () => connected ? {
        connectionId: "c", config: { ...(account ? { business_account_id: account } : {}), confirmation_template: "confirm" }, secrets: { access_token: "secret-token-value" },
      } : null,
    },
    uses: async () => uses,
    fetch: (async (url: string, init?: RequestInit) => {
      asked.push({ url: String(url), method: init?.method ?? "GET" });
      return answers.shift() ?? new Response("{}", { status: 500 });
    }) as typeof fetch,
  });
  const page = (data: unknown[], after?: string) => Response.json({ data, ...(after ? { paging: { cursors: { after }, next: "https://graph.test/next" } } : {}) });
  const check = () => runWithUser(owner, () => registry.check(ORG, owner));
  const states = async () => Object.fromEntries((await runWithUser(owner, () => registry.overview(ORG))).uses.map((u) => [u.place, u.state]));

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'templates', 'T')", [ORG]);
    owner = await addTestMember(db, ORG, "owner");
    sales = await addTestMember(db, ORG, "sales_agent");
  });
  afterEach(() => { account = "waba-1"; connected = true; answers = []; });
  afterAll(async () => {
    await db.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(db);
    await db.end();
    await pool.end();
  });

  it("starts as not checked, never as approved", async () => {
    expect(await states()).toEqual({ confirmation: "not_checked", "recipe:order_shipped": "not_checked" });
  });

  it("reads every page and only reads", async () => {
    answers = [page([one("confirm")], "p2"), page([one("shipped", "PAUSED")])];
    expect(await check()).toEqual({ count: 2, approved: 1 });
    expect(await states()).toEqual({ confirmation: "ready", "recipe:order_shipped": "not_approved" });
    expect(asked.map((a) => a.method)).toEqual(["GET", "GET"]);
    expect(asked[1]!.url).toContain("after=p2");
  });

  it("keeps the last full list when the next check fails, and hides the token", async () => {
    answers = [page([one("shipped")], "p2"), Response.json({ error: { message: "bad secret-token-value" } }, { status: 400 })];
    const error = await check().catch((e: Error & { code?: string }) => e) as Error & { code?: string };
    expect(error.code).toBe("template-check-failed");
    expect(error.message).not.toContain("secret-token-value");
    expect((await states())["recipe:order_shipped"]).toBe("not_approved");
  });

  it("does not use one account's answer for another", async () => {
    account = "waba-2";
    expect((await states()).confirmation).toBe("not_checked");
  });

  it("says what is missing before asking Meta", async () => {
    account = null;
    await expect(check()).rejects.toMatchObject({ code: "template-no-account" });
    connected = false;
    await expect(check()).rejects.toMatchObject({ code: "template-not-connected" });
  });

  it("lets only the owner write or read the list", async () => {
    answers = [page([one("confirm")])];
    await expect(runWithUser(sales, () => registry.check(ORG, sales))).rejects.toMatchObject({ code: "42501" });
    expect((await runWithUser(sales, () => registry.overview(ORG))).templates).toEqual([]);
  });
});
