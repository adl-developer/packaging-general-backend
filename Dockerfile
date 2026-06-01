FROM node:22-slim
WORKDIR /app

# Cached layer — only re-runs when package files change.
# Copy the branding patch script too: it runs as a postinstall hook during
# `npm ci`, so it must be present before npm ci (re-applies the admin login
# rename onto the freshly-installed @medusajs/dashboard).
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm ci

# Copy source
COPY . .

# Dummy env vars so `medusa build` can load medusa-config.ts without real
# secrets (config fails fast on missing JWT_SECRET/COOKIE_SECRET).
# Real values are injected by Render at runtime and override these.
ENV NODE_ENV=production \
    MEDUSA_TELEMETRY_DISABLED=true \
    MEDUSA_BACKEND_URL=http://localhost:9000 \
    DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder \
    REDIS_URL=redis://localhost:6379 \
    JWT_SECRET=build-time-placeholder \
    COOKIE_SECRET=build-time-placeholder \
    STORE_CORS=http://localhost:3000 \
    ADMIN_CORS=http://localhost:9000 \
    AUTH_CORS=http://localhost:9000

RUN npx medusa build

WORKDIR /app/.medusa/server

# Set AFTER build — caps the runtime heap only, not `npm ci` or `medusa build`.
# Sized for a 512 MB Render instance (~130 MB headroom for OS + ioredis sockets).
# Raise proportionally on a larger instance.
ENV NODE_OPTIONS=--max-old-space-size=380

EXPOSE 9000

# Run migrations then start the long-running Node web service (not serverless).
CMD ["sh", "-c", "npx medusa db:migrate && npx medusa start"]
