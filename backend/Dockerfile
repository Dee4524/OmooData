# OmooData backend on Railway. Root directory in Railway = backend/
# (repo also holds frontend/; see docs/RAILWAY-SETUP.md for serving it).
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
COPY docs/openapi.json ./docs/openapi.json
USER node
# Railway injects PORT; app listens on 0.0.0.0 when PORT is set.
CMD ["node", "src/server.ts"]
