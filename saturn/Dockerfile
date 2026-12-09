# SATURN: the API and the web console in one container.
# Railway (live) or Render builds this; the same image runs on any VPS.
# The schema (supabase/migrations) ships in the image but is applied separately: `pnpm db:migrate:operix`.
FROM node:24-slim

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
# Node directly (not `pnpm start`): one process, less memory on a 512 MB plan.
CMD ["node", "--import", "tsx", "src/server.ts"]
