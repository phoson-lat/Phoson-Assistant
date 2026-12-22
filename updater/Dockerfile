# Compose 5: older releases evaluate compose.yaml differently from current hosts.
FROM docker:29-cli

# git fetches the release; su-exec runs it as the checkout's owner.
RUN apk add --no-cache git su-exec

COPY --chmod=755 update.sh /usr/local/bin/phoson-update

ENTRYPOINT ["phoson-update"]
