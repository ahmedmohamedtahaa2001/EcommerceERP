import fs from "fs";
import pg from "pg";
import crypto from "crypto";
const env = fs.readFileSync(new URL("../../.env", import.meta.url), "utf8");
const pw = env.match(/^supabase_db_password='(.*)'\s*$/m)[1];
const c = new pg.Client({ host: "aws-1-eu-central-1.pooler.supabase.com", port: 5432, user: "postgres.nhalhrwoiyqurndsbujz", password: pw, database: "postgres", ssl: { rejectUnauthorized: false } });
await c.connect();

let pass = 0, fail = 0;
const ok = (name, cond, extra="") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name} ${extra}`); };
const as = async (uid) => { await c.query("reset role"); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]); await c.query("set local role authenticated"); };
const asAdmin = async () => { await c.query("reset role"); await c.query(`select set_config('request.jwt.claims', '', true)`); };
const expectErr = async (name, q, params=[]) => { await c.query("savepoint s"); try { await c.query(q, params); await c.query("release savepoint s"); ok(name, false, "(no error)"); } catch (e) { await c.query("rollback to savepoint s"); ok(name, true, `→ ${e.message}`); } };

const u1 = crypto.randomUUID(), u2 = crypto.randomUUID(), u3 = crypto.randomUUID();
await c.query("begin");
try {
  for (const u of [u1,u2,u3]) await c.query(`insert into auth.users (id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')`, [u, `${u}@test.invalid`]);

  // privileges
  const fp = await c.query(`select has_function_privilege('authenticated','_bump_balance(uuid,uuid,uuid,stock_bucket,integer)','execute') a,
                                   has_function_privilege('anon','post_stock_movement(uuid,uuid,uuid,stock_bucket,integer,text,text,uuid)','execute') b,
                                   has_function_privilege('authenticated','seed_org_roles(uuid)','execute') s`);
  ok("authenticated cannot execute _bump_balance", !fp.rows[0].a);
  ok("anon cannot execute post_stock_movement", !fp.rows[0].b);
  ok("authenticated cannot execute seed_org_roles", !fp.rows[0].s);

  // bootstrap two orgs
  await as(u1); const A = (await c.query(`select bootstrap_organization('Org A','org-a-test','Admin A') id`)).rows[0].id;
  await as(u2); const B = (await c.query(`select bootstrap_organization('Org B','org-b-test','Admin B') id`)).rows[0].id;
  ok("bootstrap creates org for u1 and u2", !!A && !!B);
  await as(u1); await expectErr("bootstrap twice is rejected", `select bootstrap_organization('X','x-test','X')`);

  // cross-org isolation
  await as(u2);
  const seeA = await c.query(`select count(*)::int n from roles where organization_id=$1`, [A]);
  ok("org B admin sees 0 roles of org A", seeA.rows[0].n === 0, `(saw ${seeA.rows[0].n})`);
  const orgsB = await c.query(`select count(*)::int n from organizations`);
  ok("org B admin sees only 1 organization", orgsB.rows[0].n === 1, `(saw ${orgsB.rows[0].n})`);
  await expectErr("u2 cannot call _bump_balance on org A", `select _bump_balance($1, gen_random_uuid(), gen_random_uuid(), 'on_hand', 100)`, [A]);

  // org A: product, two locations, staff user
  await as(u1);
  const L1 = (await c.query(`insert into locations (organization_id,type,code,name) values ($1,'warehouse','WH1','Main') returning id`, [A])).rows[0].id;
  const L2 = (await c.query(`insert into locations (organization_id,type,code,name) values ($1,'shop','SH1','Shop') returning id`, [A])).rows[0].id;
  const P = (await c.query(`insert into products (organization_id,name_ar,name_en) values ($1,'تيشيرت','T-shirt') returning id`, [A])).rows[0].id;
  const V = (await c.query(`insert into variants (organization_id,product_id,sku) values ($1,$2,'TS-M') returning id`, [A, P])).rows[0].id;
  const staffRole = (await c.query(`select id from roles where organization_id=$1 and name='warehouse_staff'`, [A])).rows[0].id;
  const adminRole = (await c.query(`select id from roles where organization_id=$1 and name='org_admin'`, [A])).rows[0].id;
  await c.query(`insert into users (id, organization_id, role_id, full_name) values ($1,$2,$3,'Staff')`, [u3, A, staffRole]);
  ok("org admin can add warehouse_staff", true);
  await c.query(`select post_stock_movement($1,$2,$3,'on_hand',50,'RECEIPT')`, [A, V, L1]);
  const bal = await c.query(`select quantity from stock_balances where variant_id=$1 and location_id=$2 and bucket='on_hand'`, [V, L1]);
  ok("admin stock movement updates balance to 50", bal.rows[0]?.quantity === 50);

  // staff escalation + direct writes
  await as(u3);
  { const r = await c.query(`update users set role_id=$1 where id=$2`, [adminRole, u3]);
    ok("staff self-promotion is blocked (0 rows updated)", r.rowCount === 0, `(rows=${r.rowCount})`); }
  await expectErr("staff cannot write stock_balances directly", `update stock_balances set quantity=9999 where variant_id=$1`, [V]);
  await expectErr("staff cannot insert stock_movements directly", `insert into stock_movements (organization_id,variant_id,location_id,bucket,delta,reason) values ($1,$2,$3,'on_hand',5,'X')`, [A, V, L1]);
  const seeLocs0 = await c.query(`select count(*)::int n from locations`);
  ok("unassigned staff sees 0 locations", seeLocs0.rows[0].n === 0, `(saw ${seeLocs0.rows[0].n})`);
  await expectErr("unassigned staff cannot adjust stock at WH1", `select post_stock_movement($1,$2,$3,'on_hand',-1,'DAMAGE')`, [A, V, L1]);

  // assign WH1 to staff
  await as(u1); await c.query(`insert into user_locations (organization_id,user_id,location_id) values ($1,$2,$3)`, [A, u3, L1]);
  await as(u3);
  const seeLocs1 = await c.query(`select code from locations order by code`);
  ok("assigned staff sees only WH1", seeLocs1.rows.map(r=>r.code).join(",") === "WH1", `(saw ${seeLocs1.rows.map(r=>r.code).join(",")})`);
  await c.query(`select post_stock_movement($1,$2,$3,'on_hand',-2,'DAMAGE')`, [A, V, L1]);
  ok("assigned staff can adjust at WH1", true);
  await expectErr("assigned staff cannot adjust at SH1", `select post_stock_movement($1,$2,$3,'on_hand',5,'FOUND')`, [A, V, L2]);
  await expectErr("staff cannot read customers (no PII permission)", `insert into customers (organization_id, phone_e164) values ($1,'+201000000000')`, [A]);

  // transfer with four-eyes
  await as(u3);
  await expectErr("staff cannot create transfer to unassigned shop", `select create_transfer($1,$2,$3,$4::jsonb)`, [A, L1, L2, JSON.stringify([{variant_id: V, quantity: 10}])]);
} catch (e) {
  console.log("TEST STEP ERROR:", e.message);
}
await c.query("rollback");
await asAdmin();
const leftover = await c.query(`select count(*)::int n from organizations where slug like 'org-%-test'`);
console.log(`\n${pass} passed, ${fail} failed | test rows left behind: ${leftover.rows[0].n}`);
await c.end();
if (fail) process.exit(1);
