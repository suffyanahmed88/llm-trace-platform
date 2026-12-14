# Images of the API and the worker. Build from the repository root:
#   docker build -f apps/api/Dockerfile --target api .
#   docker build -f apps/api/Dockerfile --target worker .

FROM node:24-alpine AS manifests
WORKDIR /app
# npm needs every workspace manifest to check the lock file.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/dashboard/package.json apps/dashboard/
COPY examples/demo-data/package.json examples/demo-data/
COPY packages/contracts/package.json packages/contracts/
COPY packages/sdk/package.json packages/sdk/

FROM manifests AS build
RUN npm ci --ignore-scripts --no-audit --no-fund \
  --workspace apps/api --workspace packages/contracts --include-workspace-root
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN npm run build --workspace packages/contracts --workspace apps/api

FROM manifests AS production-dependencies
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  --workspace apps/api --workspace packages/contracts

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-dependencies /app ./
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
WORKDIR /app/apps/api
USER node

FROM runtime AS worker
EXPOSE 4110
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${WORKER_PORT:-4110}/health/ready"
CMD ["node", "dist/worker.js"]

FROM runtime AS api
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-4100}/health/ready"
CMD ["node", "dist/main.js"]
