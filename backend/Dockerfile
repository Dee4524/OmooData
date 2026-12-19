# OmooData backend on Railway. Root directory in Railway = backend/
# Frontend is bundled in backend/public/ (copy of frontend/) because the
# frontend/ sibling is outside this Docker build context; / must serve
# the login wall, not fall through to the API login wall JSON.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production FRONTEND_DIR=/app/public
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
COPY docs/openapi.json ./docs/openapi.json
COPY public ./public
USER node
# Railway injects PORT; app listens on 0.0.0.0 when PORT is set.
CMD ["node", "src/server.ts"]
