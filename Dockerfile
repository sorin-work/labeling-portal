# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
RUN npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && npm cache clean --force

FROM node:22-alpine AS runtime
RUN apk add --no-cache openssl \
    && rm -rf /usr/local/lib/node_modules/npm/docs /usr/local/lib/node_modules/npm/man
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/prisma ./prisma
# the seed script reuses the domain logic (consensus, gold scoring) and makes
# its version of a dataset as the app does; tsconfig.json says what `~` is
COPY --from=build --chown=node:node /app/tsconfig.json ./
COPY --from=build --chown=node:node /app/app/domain ./app/domain
COPY --from=build --chown=node:node /app/app/models ./app/models
COPY --from=build --chown=node:node /app/app/lib ./app/lib
COPY --chown=node:node docker/entrypoint.sh /usr/local/bin/entrypoint.sh
# where the entrypoint keeps a generated SESSION_SECRET; a volume in compose
RUN mkdir -p /app/data && chown node:node /app/data
# pictures, when FILES_DIR=/app/files; a volume in compose
RUN mkdir -p /app/files && chown node:node /app/files
# the worker service runs the background jobs from the same build
COPY --chown=node:node docker/worker.mjs ./docker/worker.mjs
# the web server, which hands the client's socket address to the app
COPY --chown=node:node docker/server.mjs ./docker/server.mjs
USER node
EXPOSE 3000
ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "docker/server.mjs"]
