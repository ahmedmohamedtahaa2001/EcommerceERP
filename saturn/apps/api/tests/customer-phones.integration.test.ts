import { systemClock } from "@saturn/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CustomerInsightsService } from "../src/contexts/customers/customer-insights/service";
import { PgCustomerStore } from "../src/contexts/customers/customers/pg-store";
import { CustomerPhoneService } from "../src/contexts/customers/customers/phone-service";
import { CustomerService } from "../src/contexts/customers/customers/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { runWithUser } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-00000000cf32";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("a customer's other phones", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const phones = new CustomerPhoneService(pool);
  const customers = new CustomerService({ store: new PgCustomerStore(pool), clock: systemClock });
  const users: Record<string, string> = {};
  let n = 10_000_000;
  const next = () => `+2010${n++}`;
  const person = async (fullName: string, phone = next()) => customers.create(ORG, { phone, fullName });
  const as = <T>(role: string, work: () => Promise<T>) => runWithUser(users[role]!, work);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'phones-test', 'Phones Test')", [ORG]);
    for (const role of ["support", "viewer"]) {
      users[role] = await addTestMember(client, ORG, role);
    }
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("adds once, finds the customer by it, and removes it", async () => {
    const sara = await person("Sara");
    expect(await as("support", () => phones.add(ORG, sara.id, users.support!, { phone: "01098765432", label: " Work " }))).toEqual({ phone: "+201098765432", added: true });
    expect((await phones.add(ORG, sara.id, null, { phone: "+20 109 876 5432" })).added).toBe(false);
    expect((await phones.add(ORG, sara.id, null, { phone: sara.phone })).added).toBe(false);
    const list = await as("support", () => phones.list(ORG, sara.id));
    expect(list).toMatchObject([{ phone: "+201098765432", label: "Work", source: "person", sharedWith: [] }]);
    expect((await customers.list(ORG, { q: "0109876", limit: 10 })).map((c) => c.id)).toEqual([sara.id]);
    await phones.remove(ORG, sara.id, list[0]!.id);
    expect(await phones.list(ORG, sara.id)).toEqual([]);
    await expect(phones.remove(ORG, sara.id, list[0]!.id)).rejects.toMatchObject({ code: "phone-not-found" });
    await expect(phones.add(ORG, sara.id, null, { phone: "123" })).rejects.toMatchObject({ statusCode: 422 });
  });

  it("changes places with the main phone, and refuses another customer's main phone", async () => {
    const omar = await person("Omar");
    const mona = await person("Mona");
    const other = next();
    await phones.add(ORG, omar.id, null, { phone: other });
    await phones.add(ORG, omar.id, null, { phone: mona.phone });
    const [free, taken] = await phones.list(ORG, omar.id);
    expect(taken!.sharedWith).toEqual([{ id: mona.id, name: "Mona" }]);
    await expect(phones.makeMain(ORG, omar.id, taken!.id, null)).rejects.toMatchObject({ code: "duplicate-phone" });
    expect(await phones.list(ORG, omar.id)).toHaveLength(2); // refused whole: nothing was lost
    expect(await phones.makeMain(ORG, omar.id, free!.id, null)).toEqual({ before: omar.phone, after: other });
    expect((await customers.get(ORG, omar.id)).customer.phone).toBe(other);
    expect((await phones.list(ORG, omar.id)).map((p) => [p.phone, p.source])).toEqual([[mona.phone, "person"], [omar.phone, "was_main"]]);
  });

  it("merging keeps every phone of the customer that disappears", async () => {
    const keep = await person("Keep");
    const gone = await person("Gone");
    const shared = next();
    const own = next();
    for (const [id, phone] of [[keep.id, shared], [gone.id, shared], [gone.id, own], [gone.id, keep.phone]] as const) await phones.add(ORG, id, null, { phone });
    await new CustomerInsightsService(pool, {} as never).merge(ORG, gone.id, keep.id);
    expect((await phones.list(ORG, keep.id)).map((p) => p.phone).sort()).toEqual([shared, own, gone.phone].sort());
    expect((await customers.list(ORG, { q: gone.phone, limit: 10 })).map((c) => c.id)).toEqual([keep.id]);
  });

  it("another business sees and changes nothing, and a viewer can't write", async () => {
    const lina = await person("Lina");
    const other = "00000000-0000-4000-8000-00000000cf33";
    await expect(phones.list(other, lina.id)).rejects.toMatchObject({ code: "customer-not-found" });
    await expect(phones.add(other, lina.id, null, { phone: next() })).rejects.toMatchObject({ code: "customer-not-found" });
    await phones.add(ORG, lina.id, null, { phone: next() });
    await expect(as("viewer", () => phones.add(ORG, lina.id, users.viewer!, { phone: next() }))).rejects.toThrow();
    expect(await phones.list(ORG, lina.id)).toHaveLength(1);
  });
});
