// Rollback-only test of the reviewer's escalation paths. Reads the DB password from ../../.env.
import fs from "fs"; import pg from "pg"; import crypto from "crypto";
const env = fs.readFileSync(new URL("../../.env", import.meta.url), "utf8");
const pw = env.match(/^supabase_db_password='(.*)'\s*$/m)[1];
const c = new pg.Client({ host: "aws-1-eu-central-1.pooler.supabase.com", port: 5432, user: "postgres.nhalhrwoiyqurndsbujz", password: pw, database: "postgres", ssl: { rejectUnauthorized: false } });
await c.connect();
let pass=0, fail=0; const ok=(n,v,x="")=>{v?pass++:fail++;console.log(`${v?"PASS":"FAIL"}  ${n} ${x}`)};
const as = async (uid) => { await c.query("reset role"); await c.query(`select set_config('request.jwt.claims',$1,true)`,[JSON.stringify({sub:uid,role:"authenticated"})]); await c.query("set local role authenticated"); };
const svc = async () => { await c.query("reset role"); await c.query(`select set_config('request.jwt.claims','',true)`); };
const err = async (q,p=[]) => { await c.query("savepoint s"); try { await c.query(q,p); await c.query("release savepoint s"); return null; } catch(e){ await c.query("rollback to savepoint s"); return e.message; } };
const has = (e, s) => !!e && e.includes(s);
const [admin, hr, staff, admin2] = [1,2,3,4].map(()=>crypto.randomUUID());
await c.query("begin");
try {
  for (const u of [admin,hr,staff,admin2]) await c.query(`insert into auth.users (id,email,aud,role) values ($1,$2,'authenticated','authenticated')`,[u,`${u}@test.invalid`]);
  await as(admin); const A=(await c.query(`select bootstrap_organization('Org A','org-a-test','Admin') id`)).rows[0].id;
  const role = async n => (await c.query(`select id from roles where organization_id=$1 and name=$2`,[A,n])).rows[0].id;
  const rAdmin=await role('org_admin'), rStaff=await role('warehouse_staff');
  const L1=(await c.query(`insert into locations (organization_id,type,code,name) values ($1,'warehouse','WH1','Main') returning id`,[A])).rows[0].id;
  // custom HR role: users:read + users:manage only
  const rHr=(await c.query(`insert into roles (organization_id,name,display_name_ar,display_name_en) values ($1,'hr','موارد بشرية','HR') returning id`,[A])).rows[0].id;
  await c.query(`insert into role_permissions (organization_id,role_id,permission_key) values ($1,$2,'users:read'),($1,$2,'users:manage')`,[A,rHr]);
  await c.query(`insert into users (id,organization_id,role_id,full_name) values ($1,$2,$3,'HR'),($4,$2,$5,'Staff')`,[hr,A,rHr,staff,rStaff]);

  await as(hr);
  let e = await err(`update users set id=gen_random_uuid() where id=$1`,[hr]);
  ok("HR cannot rewrite users.id", has(e,"permission denied"), `→ ${e}`);
  e = await err(`update users set organization_id=gen_random_uuid() where id=$1`,[staff]);
  ok("HR cannot move a user to another org", has(e,"permission denied"), `→ ${e}`);
  e = await err(`update users set active=false where id=$1`,[admin]);
  ok("HR cannot deactivate the admin", has(e,"cannot_manage_user_above_own_permissions"), `→ ${e}`);
  e = await err(`update users set role_id=$1 where id=$2`,[rAdmin,staff]);
  ok("HR cannot promote staff to org_admin", has(e,"above_own_permissions"), `→ ${e}`);
  e = await err(`update users set role_id=$1 where id=$2`,[rAdmin,hr]);
  ok("HR cannot promote self", has(e,"cannot_change_own_role_or_status"), `→ ${e}`);
  e = await err(`insert into user_locations (organization_id,user_id,location_id) values ($1,$2,$3)`,[A,hr,L1]);
  ok("HR cannot assign a location to self", has(e,"cannot_change_own_locations"), `→ ${e}`);
  e = await err(`insert into user_locations (organization_id,user_id,location_id) values ($1,$2,$3)`,[A,staff,L1]);
  ok("HR cannot assign a location it can't reach", has(e,"forbidden_location"), `→ ${e}`);

  await as(admin);
  e = await err(`update roles set is_system=true where id=$1`,[rHr]);
  ok("custom role cannot be flipped to system", has(e,"system_role_is_read_only"), `→ ${e}`);
  e = await err(`update role_permissions set role_id=$1 where role_id=$2`,[rHr,rAdmin]);
  ok("role_permissions cannot be UPDATEd", has(e,"permission denied"), `→ ${e}`);
  e = await err(`update users set full_name='Renamed' where id=$1`,[staff]);
  ok("admin can still edit a profile field", e===null, e?`→ ${e}`:"");
  e = await err(`insert into user_locations (organization_id,user_id,location_id) values ($1,$2,$3)`,[A,staff,L1]);
  ok("admin can assign a location to staff", e===null, e?`→ ${e}`:"");

  // last-admin protection (deferred constraint, forced immediate for the test)
  await svc();
  e = await err(`set constraints users_keep_admin immediate; update users set active=false where id='${admin}'`);
  ok("org can't be left without an active admin", has(e,"organization_needs_an_active_admin"), `→ ${e}`);
  await c.query(`set constraints users_keep_admin deferred`);
  await c.query(`insert into users (id,organization_id,role_id,full_name) values ($1,$2,$3,'Admin 2')`,[admin2,A,rAdmin]);
  e = await err(`set constraints users_keep_admin immediate; update users set active=false where id='${admin}'`);
  ok("an admin can be deactivated when another remains", e===null, e?`→ ${e}`:"");
} catch (x) { console.log("TEST STEP ERROR:", x.message); fail++; }
await c.query("rollback"); await c.query("reset role");
const left=(await c.query(`select count(*)::int n from organizations where slug like 'org-%-test'`)).rows[0].n;
console.log(`\n${pass} passed, ${fail} failed | rows left behind: ${left}`); await c.end();
if (fail) process.exit(1);
