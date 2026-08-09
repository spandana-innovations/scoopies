# ─── Build stage ──────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS build
WORKDIR /app

# Native modules (better-sqlite3) need build tools during install.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Drop dev dependencies for the runtime image.
RUN npm prune --omit=dev

# ─── Runtime stage ────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
COPY public ./public

# Runtime data (SQLite + WhatsApp auth + uploads + backups) lives in mounted volumes.
RUN mkdir -p /app/data /app/auth_state /app/uploads /app/backups
VOLUME ["/app/data", "/app/auth_state", "/app/uploads", "/app/backups"]

EXPOSE 8080
CMD ["node", "dist/index.js"]
