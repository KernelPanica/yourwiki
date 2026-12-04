ARG YWS_CACHE_TYPE=integrated
ARG YWS_PALETTE=olive
ARG YWS_COLOR_MODE=adaptive
ARG YOURWIKI_STORAGE_PROVIDERS=local
ARG YOURWIKI_DRIVE_TRANSPORT=api

FROM golang:1.26-bookworm AS drive-build
RUN apt-get update && apt-get install -y --no-install-recommends patch && rm -rf /var/lib/apt/lists/*
COPY docker/drive/main.go /build/wiki-main.go
COPY docker/drive/drive-only.patch /build/drive-only.patch
COPY docker/drive/build.sh /build/build.sh
RUN sh /build/build.sh

FROM node:24-bookworm-slim AS transport-api
FROM transport-api AS transport-rclone
COPY --from=drive-build /out/rclone /usr/bin/rclone
COPY --from=drive-build /out/rclone-LICENSE /usr/share/doc/yourwiki/rclone-LICENSE
COPY docker/v2/rclone-settings.json /opt/yourwiki-rclone-settings.json
RUN apt-get update && apt-get install -y --no-install-recommends fuse3 && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/yourwiki-rclone-tools/fuse/usr/bin \
    && ln -s /usr/bin/rclone /opt/yourwiki-rclone-tools/rclone \
    && ln -s /usr/bin/fusermount3 /opt/yourwiki-rclone-tools/fuse/usr/bin/fusermount3 \
    && chmod u+s /usr/bin/fusermount3

FROM node:24-bookworm-slim AS web-build
ARG YOURWIKI_STORAGE_PROVIDERS
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
RUN apt-get update && apt-get install -y --no-install-recommends librsvg2-bin python3 python3-pil && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/web
COPY vendor/sdk /app/vendor/sdk
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY apps/web ./
COPY wiki/static/wiki /app/wiki/static/wiki
COPY tools/install-appearance.mjs tools/appearance-icons.py /app/tools/
RUN node /app/tools/install-appearance.mjs --root /app --scope web --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN npm run typecheck && npm run build

# Native SQLite builds must work even when a prebuilt addon is unavailable.
FROM node:24-bookworm-slim AS server-build
ARG YWS_CACHE_TYPE
ARG YOURWIKI_STORAGE_PROVIDERS
ARG YOURWIKI_DRIVE_TRANSPORT
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY vendor/sdk /app/vendor/sdk
COPY apps/server/package.json apps/server/package-lock.json ./apps/server/
RUN npm_config_nodedir=/usr/local npm ci --prefix apps/server
COPY apps/server/src ./apps/server/src
COPY apps/server/tsconfig.json ./apps/server/tsconfig.json
COPY tools/install-appearance.mjs tools/install-cache.mjs ./tools/
COPY tools/cache-redis ./tools/cache-redis
RUN node tools/install-appearance.mjs --scope server --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"
RUN npm --prefix apps/server run typecheck \
    && npm prune --prefix apps/server --omit=dev \
    && npm cache clean --force

RUN if [ "$YWS_CACHE_TYPE" = redis ]; then npm ci --prefix tools/cache-redis --omit=dev --ignore-scripts && cp -a tools/cache-redis/node_modules/* apps/server/node_modules/; fi \
    && node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"

COPY tools/install-storage.mjs tools/specialize-google.mjs tools/google-api-driver.ts ./tools/
COPY apps/web/storage-profile.mjs ./apps/web/storage-profile.mjs
RUN node tools/install-storage.mjs apps/server/src /app/staged-storage-src "$YOURWIKI_STORAGE_PROVIDERS" "$YOURWIKI_DRIVE_TRANSPORT"

FROM python:3.13-slim AS diagrams
WORKDIR /build
COPY docker/fetch_drawio.py docker/fetch_drawio.py
RUN python docker/fetch_drawio.py

FROM transport-${YOURWIKI_DRIVE_TRANSPORT} AS runtime
ARG YWS_CACHE_TYPE
LABEL net.yws.cache-type=$YWS_CACHE_TYPE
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
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates util-linux bubblewrap libreoffice-writer libreoffice-calc libreoffice-impress poppler-utils fonts-dejavu-core python3 python3-venv cabextract && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 wiki && useradd --uid 10001 --gid wiki --no-create-home wiki \
    && mkdir -p /data /backups && chown wiki:wiki /data /backups
RUN --mount=type=bind,from=server-build,source=/app/staged-storage-src/storage-installation.json,target=/tmp/installed.json \
    --mount=type=bind,source=docker/v2/network-requirements.txt,target=/tmp/constraints.txt \
    node -e "for(const p of require('/tmp/installed.json').providers){if(p==='smb')console.log('smbprotocol');if(p==='sftp')console.log('paramiko')}" > /tmp/network-selected.txt \
    && if [ -s /tmp/network-selected.txt ]; then python3 -m venv /opt/yourwiki-network && /opt/yourwiki-network/bin/pip install --no-cache-dir -c /tmp/constraints.txt -r /tmp/network-selected.txt; fi \
    && rm /tmp/network-selected.txt
COPY apps/server/package.json apps/server/package-lock.json ./apps/server/
COPY --from=server-build /app/installation-cache.json ./installation-cache.json
COPY --from=server-build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=server-build /app/staged-storage-src ./apps/server/src
COPY --from=web-build /app/installation-appearance.json ./installation-appearance.json
COPY docker/install_document_fonts.py ./docker/install_document_fonts.py
COPY package.json ./
COPY --from=web-build /app/apps/web/dist ./apps/web/dist
COPY --from=diagrams /build/wiki/static/drawio ./drawio
COPY wiki/static/wiki/fonts/office ./office-fonts
COPY docker/v2/entrypoint.sh /usr/local/bin/yourwiki-entrypoint
USER wiki
EXPOSE 3100
ENTRYPOINT ["/usr/local/bin/yourwiki-entrypoint"]
CMD ["web"]
