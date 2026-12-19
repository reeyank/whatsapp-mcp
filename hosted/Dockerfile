# syntax=docker/dockerfile:1
# Hosted multi-tenant image. Build from the repository root:
#   docker build -f hosted/Dockerfile -t whatsapp-mcp-hosted .
# Production runbook: docs/hosted-architecture.md#deployment. Requires APP_URL, BETTER_AUTH_SECRET,
# HOSTED_DATA_ENCRYPTION_KEY, DATABASE_URL, and PostgreSQL; configure Nightmail or SMTP email
# delivery for password reset/verification in production. Existing plaintext userdata migrates
# automatically on startup.
# Run a single replica per deployment (Baileys sessions and rate limits are in-process).
FROM node:24-slim AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@9.15.9
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY hosted/package.json hosted/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY hosted ./hosted
RUN pnpm build \
 && pnpm --filter @whatsapp-mcp/hosted build \
 && rm -rf hosted/.next/cache \
 && pnpm --filter @whatsapp-mcp/hosted deploy --prod /out

FROM node:24-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOST=0.0.0.0 \
    PORT=3000 \
    HOSTED_DATA_DIR=/data \
    HOSTED_TRANSPORT=baileys
WORKDIR /app
COPY --from=build /out ./
RUN mkdir -p /data /app/.next/cache && chown -R node:node /data /app/.next
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server/main.js"]
