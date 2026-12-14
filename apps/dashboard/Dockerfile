# Image of the dashboard. Build from the repository root:
#   docker build -f apps/dashboard/Dockerfile .

FROM node:24-alpine AS build
WORKDIR /app
# npm needs every workspace manifest to check the lock file.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/dashboard/package.json apps/dashboard/
COPY examples/demo-data/package.json examples/demo-data/
COPY packages/contracts/package.json packages/contracts/
COPY packages/sdk/package.json packages/sdk/
RUN npm ci --ignore-scripts --no-audit --no-fund \
  --workspace apps/dashboard --workspace packages/contracts --include-workspace-root
COPY packages/contracts packages/contracts
COPY apps/dashboard apps/dashboard
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace apps/dashboard

FROM node:24-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=4101
WORKDIR /app
COPY --from=build /app/apps/dashboard/.next/standalone ./
COPY --from=build /app/apps/dashboard/.next/static apps/dashboard/.next/static
USER node
EXPOSE 4101
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health"
CMD ["node", "apps/dashboard/server.js"]
