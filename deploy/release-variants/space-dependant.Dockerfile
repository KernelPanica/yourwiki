ARG BASE_IMAGE
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.title="yourwiki" net.yws.installation-variant="space-dependant"
ENV YWS_INSTALL_VARIANT=space-dependant
ENV YOURWIKI_AUTH_MODE=yourspace
COPY deploy/release-variants/space-dependant.json /opt/yourworkspace/release-variant.json
