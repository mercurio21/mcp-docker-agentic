FROM node:24-slim AS production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.mjs .
ENV NODE_ENV=production MCP_TRANSPORT=http MCP_HOST=0.0.0.0 MCP_PORT=8766
USER node
EXPOSE 8766
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8766/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
