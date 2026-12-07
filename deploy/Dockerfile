# One file, two images:
#   docker build -f deploy/Dockerfile --target api .   -> the API (also runs jobs and daily backups)
#   docker build -f deploy/Dockerfile --target web .   -> Caddy serving the three built frontends and proxying the API
FROM node:22-slim AS deps
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile

FROM deps AS build
ARG VITE_ROOT_DOMAIN
ARG VITE_PLATFORM_NAME=Platform
ENV VITE_ROOT_DOMAIN=$VITE_ROOT_DOMAIN VITE_PLATFORM_NAME=$VITE_PLATFORM_NAME
RUN pnpm --filter @platform/web-store --filter @platform/dashboard --filter @platform/platform-admin build

FROM deps AS api
ENV NODE_ENV=production
WORKDIR /app/apps/api
EXPOSE 4000
CMD ["pnpm", "start"]

FROM caddy:2 AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web-store/dist /srv/web-store
COPY --from=build /app/apps/dashboard/dist /srv/dashboard
COPY --from=build /app/apps/platform-admin/dist /srv/platform-admin
