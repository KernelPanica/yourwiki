ARG BASE_IMAGE
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.title="yourwiki" net.yws.installation-variant="full-workspace"
ENV YWS_INSTALL_VARIANT=full-workspace
ENV YOURWIKI_AUTH_MODE=yourspace
COPY deploy/release-variants/full-workspace.json /opt/yourworkspace/release-variant.json
