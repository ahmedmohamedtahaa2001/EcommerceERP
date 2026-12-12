import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";
import { LOCK_TTL_SECONDS } from "../src/contexts/support/work-locks/service";

/**
 * One person at a time on a ticket: Sara starts working, Omar sees her name
 * and can't change the ticket, Sara's heartbeat keeps it, the owner can take
 * it over, and a lock whose heartbeat stopped expires on its own.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000710c4";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("work locks", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });

  async function member(who: string, role: string) {
    const id = randomUUID();
    ids[who] = id;
    const email = `${who}-${id}@locks.test`;
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)",
      [id, email, await argon2Hasher.hash(PASSWORD), who]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[who] = login.json<{ token: string }>().token;
  }

  const lockUrl = () => `/v1/work-locks/ticket/${ids.ticket}`;
  const reply = (who: string) =>
    app.inject({ method: "POST", url: `/v1/tickets/${ids.ticket}/reply`, headers: as(who),
      payload: { body: "on it", internal: true } });

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'locks-test', 'Locks')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await member("owner", "owner");
    await member("Sara", "sales_agent");
    await member("Omar", "sales_agent");
    const created = await app.inject({ method: "POST", url: "/v1/tickets", headers: as("Sara"),
      payload: { subject: "Where is my order?", body: "Hi", type: "wismo", unknownCustomer: true } });
    expect(created.statusCode, created.body).toBe(201);
    ids.ticket = created.json<{ id: string }>().id;
  });

  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@locks.test'");
    await app?.close();
    await redis?.quit();
    await client.end();
    await pool.end();
  });

  it("the first person gets it; the second sees who has it and is blocked", async () => {
    const sara = await app.inject({ method: "POST", url: lockUrl(), headers: as("Sara") });
    expect(sara.statusCode, sara.body).toBe(200);
    expect(sara.json()).toMatchObject({ type: "ticket", id: ids.ticket, userId: ids.Sara, userName: "Sara" });

    const omar = await app.inject({ method: "POST", url: lockUrl(), headers: as("Omar") });
    expect(omar.statusCode).toBe(409);
    expect(omar.json()).toMatchObject({ type: expect.stringMatching(/work-locked$/), params: { name: "Sara", userId: ids.Sara } });

    const list = await app.inject({ method: "GET", url: "/v1/work-locks?type=ticket", headers: as("Omar") });
    expect(list.json<{ locks: { id: string; userName: string }[] }>().locks)
      .toEqual([expect.objectContaining({ id: ids.ticket, userName: "Sara" })]);

    // The ticket's own write routes refuse Omar, and let Sara through.
    const blocked = await reply("Omar");
    expect(blocked.statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/v1/support/tickets/${ids.ticket}/status`, headers: as("Omar"),
      payload: { status: "pending" } })).statusCode).toBe(409);
    expect((await reply("Sara")).statusCode).toBe(200);
  });

  it("heartbeats keep it; a sales agent can't take it over, the owner can", async () => {
    const beat = await app.inject({ method: "POST", url: "/v1/work-locks/heartbeat", headers: as("Sara"),
      payload: { items: [{ type: "ticket", id: ids.ticket }] } });
    expect(beat.json()).toEqual({ held: [{ type: "ticket", id: ids.ticket }] });

    const omarForce = await app.inject({ method: "POST", url: lockUrl(), headers: as("Omar"), payload: { force: true } });
    expect(omarForce.statusCode).toBe(403);

    const owner = await app.inject({ method: "POST", url: lockUrl(), headers: as("owner"), payload: { force: true } });
    expect(owner.statusCode, owner.body).toBe(200);
    expect(owner.json()).toMatchObject({ userId: ids.owner });

    // Sara's next heartbeat tells her she lost it.
    const lost = await app.inject({ method: "POST", url: "/v1/work-locks/heartbeat", headers: as("Sara"),
      payload: { items: [{ type: "ticket", id: ids.ticket }] } });
    expect(lost.json()).toEqual({ held: [] });
    expect((await reply("Sara")).statusCode).toBe(409);
  });

  it("releasing frees it; releasing someone else's lock does nothing", async () => {
    const notMine = await app.inject({ method: "DELETE", url: lockUrl(), headers: as("Omar") });
    expect(notMine.json()).toEqual({ released: false });
    const done = await app.inject({ method: "DELETE", url: lockUrl(), headers: as("owner") });
    expect(done.json()).toEqual({ released: true });
    expect((await reply("Omar")).statusCode).toBe(200);
  });

  it("a lock whose heartbeat stopped expires and can be taken", async () => {
    expect((await app.inject({ method: "POST", url: lockUrl(), headers: as("Sara") })).statusCode).toBe(200);
    await client.query(
      "update work_locks set heartbeat_at = now() - make_interval(secs => $2) where organization_id = $1",
      [ORG, LOCK_TTL_SECONDS + 5],
    );
    const list = await app.inject({ method: "GET", url: "/v1/work-locks", headers: as("Omar") });
    expect(list.json<{ locks: unknown[] }>().locks).toEqual([]);
    const omar = await app.inject({ method: "POST", url: lockUrl(), headers: as("Omar") });
    expect(omar.statusCode, omar.body).toBe(200);
    expect(omar.json()).toMatchObject({ userId: ids.Omar });
  });

  it("an item from another business, or a bad type, is refused", async () => {
    expect((await app.inject({ method: "POST", url: `/v1/work-locks/ticket/${randomUUID()}`, headers: as("Sara") })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/v1/work-locks/order/${ids.ticket}`, headers: as("Sara") })).statusCode).toBe(422);
  });
});
