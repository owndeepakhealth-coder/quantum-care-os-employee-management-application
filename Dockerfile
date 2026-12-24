# Quantum Care OS — one image, two processes (web + background worker).
FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json .npmrc ./
RUN npm ci

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production
RUN useradd --system --uid 1001 qc && mkdir -p /app/storage && chown qc /app/storage
COPY --from=build --chown=qc /app ./
USER qc
EXPOSE 3000
# Override CMD with `npm run worker` for the worker container.
CMD ["npm", "run", "start"]
