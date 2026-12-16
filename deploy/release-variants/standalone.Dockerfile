ARG BASE_IMAGE
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.title="yourwiki" net.yws.installation-variant="standalone"
ENV YWS_INSTALL_VARIANT=standalone
ENV YOURWIKI_AUTH_MODE=oidc
COPY deploy/release-variants/standalone.json /opt/yourworkspace/release-variant.json
