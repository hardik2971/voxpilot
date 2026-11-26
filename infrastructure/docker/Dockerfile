# syntax=docker/dockerfile:1.7
# Multi-stage build. One image runs the API (default, also serves the web app) or the worker:
#   docker run ... voxpilot                      → API on :4000
#   docker run ... voxpilot node dist/worker.js   → background worker
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production SERVE_WEB=true PORT=4000
WORKDIR /app
RUN useradd --create-home --uid 10001 voxpilot
COPY --from=build --chown=voxpilot /app /app
USER voxpilot
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "node dist/migrate.js && node dist/index.js"]
