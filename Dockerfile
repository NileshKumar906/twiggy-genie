FROM node:22.24.0-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --engine-strict --no-audit --no-fund

FROM base AS build
RUN npm ci --include=dev --engine-strict --no-audit --no-fund
COPY tsconfig*.json ./
COPY src/ src/
COPY web/ web/
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build /app/dist/ dist/
COPY migrations/ migrations/
COPY docs/official-sha256.json docs/dataset-integrity.json docs/
COPY scripts/acquire.ts scripts/
RUN install -d -o node -g node -m 700 /app/data
USER node
CMD ["node", "dist/server.js"]
