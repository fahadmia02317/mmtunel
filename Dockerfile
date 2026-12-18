# ---- Build stage: native modules (better-sqlite3) may need node-gyp ----
FROM node:20-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && apt-get clean
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- Runtime stage: no build tools, smaller image ----
FROM node:20-bookworm-slim
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY public ./public
COPY bridge ./bridge
COPY scripts ./scripts
ENV NODE_ENV=production
EXPOSE 8080
RUN mkdir -p data && chown -R node:node /app
VOLUME ["/app/data"]
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "src/server.js"]
