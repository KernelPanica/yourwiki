ARG YOURWIKI_NODE_IMAGE=node:24-bookworm-slim
ARG YWS_DATABASE_TYPE=integrated
ARG YWS_CACHE_TYPE=integrated
ARG YWS_SESSION_TYPE=integrated
ARG YWS_PALETTE=olive
ARG YWS_COLOR_MODE=adaptive
ARG YOURWIKI_STORAGE_PROVIDERS=local
ARG YOURWIKI_DRIVE_TRANSPORT=api

FROM node:24-bookworm-slim AS database-tools-integrated
RUN mkdir -p /selected
FROM postgres:16-bookworm AS database-tools-postgres
RUN mkdir -p /selected && cp /usr/lib/postgresql/16/bin/pg_dump /usr/lib/postgresql/16/bin/pg_restore /usr/lib/postgresql/16/bin/psql /selected/
FROM database-tools-${YWS_DATABASE_TYPE} AS database-tools

FROM golang:1.26-bookworm AS drive-build
RUN apt-get update && apt-get install -y --no-install-recommends patch && rm -rf /var/lib/apt/lists/*
COPY docker/drive/main.go /build/wiki-main.go
COPY docker/drive/drive-only.patch /build/drive-only.patch
COPY docker/drive/build.sh /build/build.sh
RUN sh /build/build.sh

FROM ${YOURWIKI_NODE_IMAGE} AS transport-api
FROM transport-api AS transport-rclone
COPY --from=drive-build /out/rclone /usr/bin/rclone
COPY --from=drive-build /out/rclone-LICENSE /usr/share/doc/yourwiki/rclone-LICENSE
COPY docker/v2/rclone-settings.json /opt/yourwiki-rclone-settings.json
RUN apt-get update && apt-get install -y --no-install-recommends fuse3 && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/yourwiki-rclone-tools/fuse/usr/bin \
    && ln -s /usr/bin/rclone /opt/yourwiki-rclone-tools/rclone \
    && ln -s /usr/bin/fusermount3 /opt/yourwiki-rclone-tools/fuse/usr/bin/fusermount3 \
    && chmod u+s /usr/bin/fusermount3

FROM golang:1.27-bookworm AS network-build
ARG YOURWIKI_STORAGE_PROVIDERS
WORKDIR /build
COPY tools/network-transport ./
RUN sh build.sh "$YOURWIKI_STORAGE_PROVIDERS" /out

FROM node:24-bookworm-slim AS web-build
ARG YOURWIKI_STORAGE_PROVIDERS
ARG YOURWIKI_PREVIOUS_TASK_ORIGIN=""
ARG YOURWIKI_CURRENT_TASK_ORIGIN=""
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
RUN apt-get update && apt-get install -y --no-install-recommends librsvg2-bin imagemagick && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/web
COPY vendor/sdk /app/vendor/sdk
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY apps/web ./
COPY apps/shared/raster-image.ts apps/shared/package.json /app/apps/shared/
COPY wiki/static/wiki /app/wiki/static/wiki
COPY tools/sdk-compile-css.mjs tools/install-appearance.mjs tools/appearance-icons.mjs /app/tools/
RUN node /app/tools/install-appearance.mjs --root /app --scope web --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN npm run typecheck && npm run build

# better-sqlite3 ships Linux x64 and arm64 N-API binaries in the pinned package.
FROM node:24-bookworm-slim AS server-build
ARG YWS_DATABASE_TYPE
ARG YWS_CACHE_TYPE
ARG YWS_SESSION_TYPE
ARG YOURWIKI_STORAGE_PROVIDERS
ARG YOURWIKI_DRIVE_TRANSPORT
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
WORKDIR /app
COPY vendor/sdk /app/vendor/sdk
COPY apps/server/package.json apps/server/package-lock.json ./apps/server/
RUN npm ci --prefix apps/server --ignore-scripts \
    && cd apps/server && node -e "const db=new (require('better-sqlite3'))(':memory:'); db.prepare('SELECT 1').get(); db.close()"
COPY tools/postgres/package*.json ./tools/postgres/
RUN mkdir /selected-db && if [ "$YWS_DATABASE_TYPE" = postgres ]; then npm ci --prefix tools/postgres --omit=dev --ignore-scripts && cp -a tools/postgres /selected-db/; fi
COPY apps/server/src ./apps/server/src
COPY apps/web/src/terminal-theme.css ./apps/web/src/terminal-theme.css
COPY apps/shared/raster-image.ts apps/shared/package.json ./apps/shared/
COPY apps/server/vendor ./apps/server/vendor
COPY apps/server/tsconfig.json ./apps/server/tsconfig.json
COPY tools/sdk-compile-css.mjs tools/install-appearance.mjs tools/install-cache.mjs tools/install-sessions.mjs ./tools/
COPY tools/cache-redis ./tools/cache-redis
RUN node tools/install-appearance.mjs --scope server --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"
RUN node tools/install-sessions.mjs --type "$YWS_SESSION_TYPE"
# Check only the sources copied into this image; CI retains the complete product/tools check.
RUN node -e "const fs=require('node:fs');const path='apps/server/tsconfig.json';const config=JSON.parse(fs.readFileSync(path,'utf8'));config.include=['src/**/*.ts'];config.exclude=['src/**/*.test.ts'];fs.writeFileSync(path,JSON.stringify(config))"
RUN cd apps/server && ./node_modules/.bin/tsc --noEmit \
    && npm prune --omit=dev \
    && npm cache clean --force

RUN if [ "$YWS_CACHE_TYPE" = redis ] || [ "$YWS_SESSION_TYPE" = redis ]; then npm ci --prefix tools/cache-redis --omit=dev --ignore-scripts && cp -a tools/cache-redis/node_modules/* apps/server/node_modules/; fi \
    && node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"

COPY tools/install-storage.mjs tools/specialize-google.mjs tools/google-api-driver.ts tools/select-postgres.mjs ./tools/
COPY apps/web/storage-profile.mjs ./apps/web/storage-profile.mjs
RUN node tools/install-storage.mjs apps/server/src /app/staged-storage-src "$YOURWIKI_STORAGE_PROVIDERS" "$YOURWIKI_DRIVE_TRANSPORT" \
    && node tools/select-postgres.mjs /app/staged-storage-src "$YWS_DATABASE_TYPE" \
    && if [ "$YWS_DATABASE_TYPE" = integrated ]; then rm -rf apps/server/node_modules/@yourworkspace/postgres apps/server/node_modules/pg; else rm -f /app/staged-storage-src/postgres/product-schema.generate.ts /app/staged-storage-src/postgres/*.test.ts; if [ "$YOURWIKI_DRIVE_TRANSPORT" = api ]; then rm -rf apps/server/node_modules/better-sqlite3; fi; fi \
    && node -e "require('fs').writeFileSync('/app/installation-database.json',JSON.stringify({type:process.argv[1]}))" "$YWS_DATABASE_TYPE"

FROM node:24-bookworm-slim AS diagrams
RUN apt-get update && apt-get install -y --no-install-recommends unzip ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY docker/fetch_drawio.mjs docker/fetch_drawio.mjs
RUN node docker/fetch_drawio.mjs

FROM transport-${YOURWIKI_DRIVE_TRANSPORT} AS runtime
ARG YWS_DATABASE_TYPE
ARG YWS_CACHE_TYPE
ARG YWS_SESSION_TYPE
LABEL net.yws.cache-type=$YWS_CACHE_TYPE net.yws.session-type=$YWS_SESSION_TYPE net.yws.database-type=$YWS_DATABASE_TYPE
ARG YOURWIKI_STORAGE_PROVIDERS
ARG YOURWIKI_DRIVE_TRANSPORT
ENV YOURWIKI_DRIVE_TRANSPORT=$YOURWIKI_DRIVE_TRANSPORT
LABEL net.yws.storage-providers=$YOURWIKI_STORAGE_PROVIDERS net.yws.drive-transport=$YOURWIKI_DRIVE_TRANSPORT
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
LABEL net.yws.palette=$YWS_PALETTE net.yws.color-mode=$YWS_COLOR_MODE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.${YOURWIKI_STORAGE_PROVIDERS}.${YOURWIKI_DRIVE_TRANSPORT}"
ENV NODE_ENV=production HOME=/tmp YOURWIKI_DATA=/data YOURWIKI_DRAWIO_ROOT=/app/drawio YOURWIKI_OFFICE_FONTS_ROOT=/app/office-fonts
WORKDIR /app
COPY --from=database-tools /selected/ /usr/local/bin/
RUN apt-get update && if [ "$YWS_DATABASE_TYPE" = postgres ]; then apt-get install -y --no-install-recommends libpq5 libreadline8 liblz4-1 libzstd1 && pg_dump --version && pg_restore --version && psql --version; fi && apt-get install -y --no-install-recommends ca-certificates util-linux bubblewrap libreoffice-writer libreoffice-calc libreoffice-impress poppler-utils fonts-dejavu-core cabextract && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 wiki && useradd --uid 10001 --gid wiki --no-create-home wiki \
    && mkdir -p /data /backups && chown wiki:wiki /data /backups
COPY --from=network-build /out/ /opt/
COPY apps/server/package.json apps/server/package-lock.json ./apps/server/
COPY --from=server-build /selected-db/ ./tools/
COPY --from=server-build /app/installation-database.json ./installation-database.json
COPY --from=server-build /app/installation-cache.json ./installation-cache.json
COPY --from=server-build /app/installation-sessions.json ./installation-sessions.json
COPY --from=server-build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=server-build /app/staged-storage-src ./apps/server/src
COPY --from=server-build /app/apps/shared ./apps/shared
COPY --from=server-build /app/apps/server/vendor ./apps/server/vendor
COPY --from=web-build /app/installation-appearance.json ./installation-appearance.json
COPY docker/install_document_fonts.mjs ./docker/install_document_fonts.mjs
COPY tools/maintenance ./tools/maintenance
COPY package.json ./
COPY --from=web-build /app/apps/web/dist ./apps/web/dist
COPY --from=diagrams /build/wiki/static/drawio ./drawio
COPY wiki/static/wiki/fonts/office ./office-fonts
COPY docker/v2/entrypoint.sh /usr/local/bin/yourwiki-entrypoint
USER wiki
EXPOSE 3100
ENTRYPOINT ["/usr/local/bin/yourwiki-entrypoint"]
CMD ["web"]

# Preserve the existing integrated profile identity; external sessions add explicit storage axes.
FROM runtime AS installed-integrated-integrated
FROM runtime AS installed-integrated-redis
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.${YOURWIKI_STORAGE_PROVIDERS}.${YOURWIKI_DRIVE_TRANSPORT}.integrated.redis"
FROM runtime AS installed-postgres-integrated
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.${YOURWIKI_STORAGE_PROVIDERS}.${YOURWIKI_DRIVE_TRANSPORT}.postgres.integrated"
FROM runtime AS installed-postgres-redis
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.${YOURWIKI_STORAGE_PROVIDERS}.${YOURWIKI_DRIVE_TRANSPORT}.postgres.redis"
FROM installed-${YWS_DATABASE_TYPE}-${YWS_SESSION_TYPE} AS installed
