FROM node:22-bookworm-slim AS build
WORKDIR /app
ARG RASD_EDITION=production-empty
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN node scripts/ensure-container-edition.mjs "$RASD_EDITION" && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production DEMO_MODE=false HOST=0.0.0.0 PORT=3000 TZ=Asia/Baghdad DATABASE_PATH=/app/data/production.sqlite
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/release-edition.json ./release-edition.json
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
