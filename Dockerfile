# 同時通訳: one long-lived Node process serving the UI and the WebSocket relay.
# Rooms and sessions live in memory, so run exactly one instance; session-only sticky routing is insufficient.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    JIDO_BROWSER_AUTOSTART=1 \
    JIDO_BROWSER_LISTEN_HOST=0.0.0.0 \
    PORT=8787
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# JIDO_BROWSER_ORIGIN (https://your-domain) is required. Set JIDO_BROWSER_TRUST_PROXY=1 behind the platform's proxy.
CMD ["node", "dist/server.cjs"]
