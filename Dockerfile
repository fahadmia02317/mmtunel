FROM node:20-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p data && chown -R node:node /app
COPY src ./src
COPY public ./public
COPY bridge ./bridge
COPY scripts ./scripts
ENV NODE_ENV=production
EXPOSE 8080
VOLUME ["/app/data"]
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "src/server.js"]
