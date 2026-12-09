# SATURN hosting guide

This guide covers two things:
- how SATURN is hosted for the free demo today
- how to move it to a Hostinger VPS, step by step

No passwords or keys are written here. They live in `saturn/.env.render` and `saturn/.env.render-full` on the owner's Mac. Git ignores both files.

---

## 1. What SATURN needs to run

| Part | What it does | Why it matters for hosting |
|---|---|---|
| **API** (`saturn/apps/api`, Node 24) | Business logic, sign-in, the `/v1` endpoints | Must run all the time. Background jobs run on timers: Shopify sync every hour, Bosta tracking every 10 minutes, follow-ups, job queue. |
| **Console** (`saturn/apps/web`) | The screens people use | Built once into static files. The API serves them (`WEB_DIST_DIR`), so there is **one URL** and no cross-site (CORS) setup. |
| **PostgreSQL** | All business data | Live updates use a connection that stays open (`LISTEN/NOTIFY`). Use a session connection, not the transaction pooler. |
| **Redis** | Sign-in sessions and rate limits | The API won't start without it (`apps/api/src/server.ts`). |
| **HTTPS URL** | Public address | Shopify webhooks, Bosta webhooks and n8n need a public HTTPS address. |

Because of the timers and the open database connection, SATURN can't run on serverless platforms (Netlify Functions, Cloudflare Workers, Vercel functions). It needs one server that stays on.

Everything is packaged in **one Docker image**: `saturn/Dockerfile`. The same image runs on Render, Railway, or a VPS.

---

## 2. Current infrastructure (free demo)

```
                 Browser (owner, team)          Shopify / Bosta / n8n
                          │                              │
                          ▼  HTTPS                       ▼  HTTPS
              ┌───────────────────────────────────────────────────┐
              │  App host (Railway or Render, free/trial)          │
              │  Docker image from saturn/Dockerfile               │
              │  ┌──────────────┐   serves   ┌──────────────────┐  │
              │  │ API (Node)   │──────────▶ │ Console (static) │  │
              │  └──────┬───────┘            └──────────────────┘  │
              └─────────┼──────────────────────────────────────────┘
                        │
         ┌──────────────┴───────────────┐
         ▼ TLS, port 5432                ▼ TLS (rediss://)
 ┌──────────────────────────┐   ┌────────────────────────┐
 │ Supabase Postgres         │   │ Upstash Redis           │
 │ project nhalhrwoiyqurndsbujz │   │ eu-central-1 (Frankfurt) │
 │ Session pooler, Frankfurt │   │ free: 256 MB            │
 │ free: 500 MB              │   └────────────────────────┘
 └──────────────────────────┘
```

| Part | Service | State |
|---|---|---|
| Database | Supabase, session pooler `aws-1-eu-central-1.pooler.supabase.com:5432` | Done. All migrations applied. Business **Je-X clothing Brand** with 8 team accounts. Owner: `ahmed.mohamed.tahaa.2001@gmail.com`. |
| Redis | Upstash, Frankfurt | Done. Connection tested. |
| App host | Render (blocked by a card check) → Railway (trial credit) | In progress |
| Shopify | Test store `je-x-clothing-brand.myshopify.com` | Connect from the **Integrations** page after deploy |
| Bosta | — | Env vars set to `unused`; connect the real account from **Integrations** later |

### Environment variables (names only)

| Variable | Value |
|---|---|
| `DATABASE_URL` | Supabase session pooler URL. Symbols in the password must be URL-encoded. |
| `REDIS_URL` | Upstash `rediss://` URL |
| `DATABASE_SSL` | `require` |
| `DATABASE_POOL_MAX` | `5` |
| `SATURN_AUTH` | `local` |
| `NODE_ENV` | `production` |
| `OPERIX_SECRETS_KEY` | 32 random bytes, base64. **Keep it forever**: saved Shopify and Bosta credentials are encrypted with it. Losing it means reconnecting them. |
| `BOSTA_API_KEY`, `BOSTA_BASE_URL`, `POSTA_API_KEY`, `POSTA_BASE_URL`, `JT_API_KEY`, `JT_BASE_URL` | `unused` until a carrier is connected. Production refuses to start when any of them is empty. |
| `PORT` | Set by the host (Render, Railway). The image defaults to `3001`. |

### Limits of the free demo

- **Render free:** sleeps after 15 minutes without traffic; the first visit takes about a minute. Timers and webhooks don't run while it sleeps. It also asked this account for a card check ($1, refunded).
- **Railway:** a one-time trial credit, which runs out within weeks.
- **Supabase free:** pauses after 7 days without database activity. Restore it from the dashboard.

That's fine for a demo, not for daily work. For daily work, move to a VPS.

---

## 3. Target infrastructure: Hostinger VPS

```
        Browser / Shopify / Bosta / n8n
                     │  HTTPS (443)
                     ▼
 ┌──────────────────────────────────────────────────┐
 │  Hostinger VPS KVM 1 (Ubuntu 24.04 + Docker)      │
 │  Firewall: 22, 80, 443 only                       │
 │                                                  │
 │  ┌────────────┐  http://saturn:3001  ┌─────────┐  │
 │  │ Caddy      │────────────────────▶│ SATURN  │  │
 │  │ auto HTTPS │                      │ API +   │  │
 │  │ (Let's     │                      │ console │  │
 │  │ Encrypt)   │                      └────┬────┘  │
 │  └────────────┘                           │       │
 │  (optional later: n8n, Postgres, Redis here)       │
 └───────────────────────────────────────────┼───────┘
                                             │
                 ┌───────────────────────────┴──────┐
                 ▼                                  ▼
        Supabase Postgres                    Upstash Redis
        (unchanged)                          (unchanged)
```

### What changes

| | Free demo | Hostinger VPS |
|---|---|---|
| App host | Render or Railway | Your own VPS, Docker Compose |
| HTTPS | Given by the host | Caddy, automatic Let's Encrypt certificate |
| Address | `*.onrender.com` or `*.up.railway.app` | Your domain (`app.<your-domain>`) or free `saturn.<ip>.sslip.io` |
| Sleeping | Yes (Render) | Never. Timers and webhooks run 24/7. |
| Cost | Free or trial | VPS plan, paid monthly or yearly |
| Database and Redis | Supabase + Upstash | **Same.** You can move them onto the VPS later. |
| Code | — | **No changes.** Same Dockerfile, same variables. |

### Which Hostinger product

- **Buy: VPS (KVM).** KVM 1 (1 vCPU, 4 GB RAM) is enough; SATURN uses about 170 MB.
- **Don't buy:** web hosting, shared, cloud, or WordPress plans. They can't run Docker, a server that stays on, or background jobs.

---

## 4. Moving to Hostinger, step by step

### Step 1: Buy and set up the VPS (owner, about 15 minutes)

1. Buy **Hostinger VPS → KVM 1**.
2. In the setup wizard:
   - **Operating system:** *Ubuntu 24.04 with Docker* (application template).
   - **Location:** Germany, France or the Netherlands, close to Supabase in Frankfurt.
   - **Root password:** strong, saved in a password manager.
3. In hPanel → **VPS → Overview**, copy the **IP address**.
4. Choose the address:
   - **Own domain:** in its DNS, add an **A record**, for example `app` → VPS IP. Wait until `dig +short app.<domain>` shows the IP.
   - **No domain:** use `saturn.<IP-with-dashes>.sslip.io`, for example `saturn.31-97-1-2.sslip.io`. It needs no setup.
5. Put your Mac's SSH key on the server, so no password is needed after this:
   ```sh
   ssh-copy-id root@<VPS_IP>
   ssh root@<VPS_IP> 'docker --version && docker compose version'
   ```

### Step 2: Secure the server (about 5 minutes)

```sh
ssh root@<VPS_IP>

apt update && apt -y upgrade
apt -y install ufw unattended-upgrades git
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
dpkg-reconfigure -f noninteractive unattended-upgrades

# Sign in with keys only, once ssh-copy-id has worked
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl reload ssh
```

Hostinger also has a firewall in hPanel (VPS → Security → Firewall). If you turn it on, allow the same three ports.

### Step 3: Get the code onto the server

```sh
mkdir -p /opt/saturn && cd /opt/saturn
git clone --branch main https://github.com/ahmedmohamedtahaa2001/EcommerceERP.git repo
```

The repository is private, so this command needs access. Either:
- add a **deploy key** (GitHub → repo → Settings → Deploy keys, read-only) and clone with `git@github.com:...`, or
- copy the folder from the Mac instead:
  ```sh
  rsync -az --exclude node_modules saturn/ root@<VPS_IP>:/opt/saturn/repo/saturn/
  ```

### Step 4: Copy the secrets (from the Mac, never through Git)

```sh
scp saturn/.env.render-full root@<VPS_IP>:/opt/saturn/saturn.env
ssh root@<VPS_IP> 'chmod 600 /opt/saturn/saturn.env'
```

Use the **same** `OPERIX_SECRETS_KEY` as the demo, or saved integrations stop working.

### Step 5: Docker Compose with Caddy

Create `/opt/saturn/docker-compose.yml`:

```yaml
services:
  saturn:
    build:
      context: ./repo/saturn
      dockerfile: Dockerfile
    image: saturn:latest
    env_file: ./saturn.env
    environment:
      PORT: "3001"
    restart: always
    expose:
      - "3001"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://localhost:3001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3

  caddy:
    image: caddy:2
    restart: always
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    depends_on:
      - saturn

volumes:
  caddy_data:
  caddy_config:
```

Create `/opt/saturn/Caddyfile` with your address:

```
app.<your-domain> {
    encode gzip
    reverse_proxy saturn:3001 {
        flush_interval -1
    }
}
```

`flush_interval -1` sends live updates (server-sent events) right away instead of buffering them.

### Step 6: Start it

```sh
cd /opt/saturn
docker compose up -d --build        # first build takes 5–10 minutes
docker compose ps                    # both services "running", saturn "healthy"
docker compose logs -f saturn        # should show the server listening
curl -s https://app.<your-domain>/healthz
```

Then open `https://app.<your-domain>` and sign in with the owner account.

### Step 7: Connect the outside world

1. **Integrations** page: connect Shopify (`je-x-clothing-brand.myshopify.com`) and, later, Bosta.
2. Shopify webhooks and Bosta webhooks: use `https://app.<your-domain>/v1/...`.
3. n8n: create a SATURN API key (**Administration → API keys**) and set the new URL in each workflow's **Settings** node.
4. **Administration → Team:** reset passwords for the demo team, or invite the real team.
5. Change the owner password after the demo.

### Step 8: Turn off the free demo host

Once the VPS works, delete the Render or Railway service so two servers don't run the same timers against one database (double syncs).

---

## 5. Day-to-day operations on the VPS

| Task | Command (on the VPS, in `/opt/saturn`) |
|---|---|
| Deploy a new version | `cd repo && git pull && cd .. && docker compose up -d --build saturn` |
| See logs | `docker compose logs -f --tail=200 saturn` |
| Restart | `docker compose restart saturn` |
| Status | `docker compose ps` |
| Apply new database migrations | From the Mac: `cd saturn && DATABASE_URL=... DATABASE_SSL=require pnpm db:migrate:operix` (before deploying code that needs them) |
| Free disk space | `docker image prune -f` |

**Backups:** Supabase free plan has no point-in-time recovery. Take a regular `pg_dump` (see `docs/operix-database.md`) and keep it off the server.

---

## 6. Optional later: everything on the VPS

When Supabase or Upstash limits get tight (500 MB of data, 7-day pause), add `postgres:16` and `redis:7` services to the same `docker-compose.yml`. Move the data with the procedure in `docs/operix-database.md`, then point `DATABASE_URL` and `REDIS_URL` at the local services. n8n can run on the same VPS too, behind the same Caddy, under `n8n.<your-domain>`.

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| Caddy can't get a certificate | The DNS A record doesn't point to the VPS yet, or port 80/443 is blocked (ufw or the hPanel firewall). |
| `Missing carrier settings for production` | A carrier variable is empty. Set it to `unused`. |
| `Invalid URL` on start | The database password has symbols. URL-encode it in `DATABASE_URL`. |
| `The server does not support SSL connections` | `DATABASE_URL` points to a local database, not Supabase. Check the env file. |
| Live updates don't arrive | Use the Supabase **session** pooler (5432), not the transaction pooler (6543); keep `flush_interval -1` in Caddy. |
| Can't sign in after a restart | Redis was emptied (expected: sign in again), or `REDIS_URL` is wrong. |
| Saved Shopify credentials stopped working | `OPERIX_SECRETS_KEY` changed. Restore the old key, or reconnect in Integrations. |
| Site down after the Supabase project paused | Restore it in the Supabase dashboard, then `docker compose restart saturn`. |
