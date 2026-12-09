# SATURN: the API and the web console in one container.
# Railway (live) or Render builds this; the same image runs on any VPS.
# The schema (supabase/migrations) ships in the image but is applied separately: `pnpm db:migrate:operix`.
FROM node:26-slim

ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable

WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
  && pnpm --filter @saturn/web build

ENV NODE_ENV=production \
    WEB_DIST_DIR=/app/apps/web/dist \
    PORT=3001
EXPOSE 3001

WORKDIR /app/apps/api
# The app only reads its files at runtime: run without root privileges.
USER node
# Liveness for hosts that use Docker's health status (Railway/Render use /healthz too).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Node directly (not `pnpm start`): one process, and SIGTERM reaches the
# app for a graceful shutdown.
CMD ["node", "--import", "tsx", "src/server.ts"]
