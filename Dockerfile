# syntax=docker/dockerfile:1

# ---- build: compile the Mastra server into .mastra/output -------------------
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
# `mastra build` bundles the app and installs its runtime deps into
# .mastra/output/node_modules (native libsql binary for this platform included).
RUN npx mastra build

# ---- runtime: just the build output, non-root, data on a volume ------------
FROM node:22-slim
ENV NODE_ENV=production \
    PORT=4111 \
    MASTRA_HOST=0.0.0.0 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/.mastra/output ./
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4111
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4111/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "index.mjs"]
