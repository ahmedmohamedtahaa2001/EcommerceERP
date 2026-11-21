import fs from "fs"; import pg from "pg"; import crypto from "crypto";
const env = fs.readFileSync(new URL("../../.env", import.meta.url), "utf8");
const pw = env.match(/^supabase_db_password='(.*)'\s*$/m)[1];
const c = new pg.Client({ host: "aws-1-eu-central-1.pooler.supabase.com", port: 5432, user: "postgres.nhalhrwoiyqurndsbujz", password: pw, database: "postgres", ssl: { rejectUnauthorized: false } });
await c.connect();
let pass=0, fail=0; const ok=(n,c2,x="")=>{c2?pass++:fail++;console.log(`${c2?"PASS":"FAIL"}  ${n} ${x}`)};
const as = async (uid) => { await c.query("reset role"); await c.query(`select set_config('request.jwt.claims',$1,true)`,[JSON.stringify({sub:uid,role:"authenticated"})]); await c.query("set local role authenticated"); };
const err = async (q,p=[]) => { await c.query("savepoint s"); try { await c.query(q,p); await c.query("release savepoint s"); return null; } catch(e){ await c.query("rollback to savepoint s"); return e.message; } };
const [u1,u3,u4] = [crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
await c.query("begin");
for (const u of [u1,u3,u4]) await c.query(`insert into auth.users (id,email,aud,role) values ($1,$2,'authenticated','authenticated')`,[u,`${u}@test.invalid`]);
await as(u1); const A=(await c.query(`select bootstrap_organization('Org A','org-a-test','Admin') id`)).rows[0].id;
const role = async n => (await c.query(`select id from roles where organization_id=$1 and name=$2`,[A,n])).rows[0].id;
const staff=await role('warehouse_staff'), admin=await role('org_admin'), viewer=await role('viewer');
const L1=(await c.query(`insert into locations (organization_id,type,code,name) values ($1,'warehouse','WH1','Main') returning id`,[A])).rows[0].id;
const L2=(await c.query(`insert into locations (organization_id,type,code,name) values ($1,'shop','SH1','Shop') returning id`,[A])).rows[0].id;
await c.query(`insert into users (id,organization_id,role_id,full_name) values ($1,$2,$3,'Staff'),($4,$2,$5,'Viewer')`,[u3,A,staff,u4,viewer]);
await c.query(`insert into user_locations (organization_id,user_id,location_id) values ($1,$2,$3)`,[A,u3,L1]);

await as(u3);
const r = await c.query(`update users set role_id=$1 where id=$2`,[admin,u3]);
await as(u1); const still=(await c.query(`select role_id from users where id=$1`,[u3])).rows[0].role_id;
ok("staff self-promotion updates 0 rows and role is unchanged", r.rowCount===0 && still===staff, `(rows=${r.rowCount})`);

await as(u1);
let e = await err(`update users set role_id=$1 where id=$2`,[viewer,u1]);
ok("admin cannot change own role (trigger)", e && e.includes("cannot_change_own_role"), `→ ${e}`);
e = await err(`update roles set name='hacked' where id=$1`,[staff]);
ok("system role cannot be edited", e && e.includes("system_role_is_read_only"), `→ ${e}`);
e = await err(`insert into role_permissions (organization_id,role_id,permission_key) values ($1,$2,'users:manage')`,[A,staff]);
ok("cannot add permissions to a system role", e && e.includes("system_role_is_read_only"), `→ ${e}`);
const custom=(await c.query(`insert into roles (organization_id,name,display_name_ar,display_name_en) values ($1,'packer','مغلف','Packer') returning id`,[A])).rows[0].id;
e = await err(`insert into role_permissions (organization_id,role_id,permission_key) values ($1,$2,'inventory:read')`,[A,custom]);
ok("admin can build a custom role", e===null, e?`→ ${e}`:"");

await as(u3);
e = await err(`select create_transfer($1,$2,$3,$4::jsonb)`,[A,L1,L2,JSON.stringify([{variant_id:crypto.randomUUID(),quantity:1}])]);
ok("staff cannot create a transfer to an unassigned shop", e && e.includes("forbidden_location"), `→ ${e}`);

await as(u4);
const cp = await c.query(`select count(*)::int n from customers_public`);
e = await err(`select * from customers`);
ok("viewer can query customers_public (masked view)", cp.rows.length===1);
const raw = await c.query(`select count(*)::int n from customers`);
ok("viewer sees 0 rows in raw customers table", raw.rows[0].n===0);

await c.query("rollback"); await c.query("reset role");
const left=(await c.query(`select count(*)::int n from organizations where slug like 'org-%-test'`)).rows[0].n;
console.log(`\n${pass} passed, ${fail} failed | rows left behind: ${left}`); await c.end();
