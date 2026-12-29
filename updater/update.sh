#!/bin/sh
# The updater service: installs the release requested from Settings -> About.
#
# The request is written by the web server's container, so nothing in it is trusted: only a
# version number is read, it must be a tag of the checkout's origin, and it must be newer
# than the installed version.
#
# Usage: phoson-update            serve requests
#        phoson-update once       serve a pending request and exit
#        phoson-update replace    recreate the updater service (run after an update)
set -eu

UPDATE_DIR="${UPDATE_DIR:-/update}"
REPO_DIR="${PHOSON_DIR:-}"
BACKUP_DIR="${REPO_DIR}/var/backups"
REQUEST="${UPDATE_DIR}/request.json"
STATUS="${UPDATE_DIR}/status.json"
KEEP_BACKUPS=3
SERVER_UID=10001

target=""
finished=0

# Messages are fixed strings and validated versions, so they need no JSON escaping.
report() {
  tmp="${STATUS}.$$"
  printf '{"state":"%s","version":"%s","message":"%s","updated_at":"%s"}\n' \
    "$1" "$target" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$STATUS"
}

fail() {
  finished=1
  report failed "$1"
  echo "Update failed: $1" >&2
  exit 1
}

on_exit() {
  [ "$finished" -eq 1 ] || report failed "The update stopped unexpectedly. See: docker compose logs updater"
}

# Git runs as the checkout's owner, so updates leave no root-owned files behind.
repo_git() {
  owner="$(stat -c %u:%g "$REPO_DIR")"
  if [ "$(id -u)" -eq 0 ] && [ "$owner" != "0:0" ]; then
    HOME=/tmp su-exec "$owner" git -C "$REPO_DIR" "$@"
  else
    git -C "$REPO_DIR" "$@"
  fi
}

compose() {
  docker compose --project-directory "$REPO_DIR" -f "${REPO_DIR}/compose.yaml" "$@"
}

installed_version() {
  sed -n 's/^version = "\(.*\)"/\1/p' "${REPO_DIR}/backend/pyproject.toml" | head -n1
}

# Whether the agent's commands run on the host, without the container sandbox.
host_sandbox() {
  grep -q '^SANDBOX_URL=[^#]*host\.docker\.internal' "${REPO_DIR}/.env" 2>/dev/null
}

# Every service of the checked-out release but this one; host-sandbox installs also run
# without the container sandbox.
services() {
  skip="updater"
  if host_sandbox; then
    skip="updater|sandbox"
  fi
  compose config --services | grep -Evx "$skip"
}

# Record the release in .env, keeping the file's owner and permissions.
set_version() {
  updated="$(grep -v '^PHOSON_VERSION=' "${REPO_DIR}/.env" || true)"
  printf '%s\nPHOSON_VERSION=%s\n' "$updated" "$1" > "${REPO_DIR}/.env"
}

# Wrapped in a function so the shell has read the whole script before git changes the checkout.
update() {
  target="$(sed -n 's/.*"version" *: *"\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' "$REQUEST" | head -n1)"
  rm -f "$REQUEST"
  trap on_exit EXIT

  [ -n "$target" ] || fail "The update request has no valid version."
  current="$(installed_version)"
  [ "$current" != "$target" ] && [ "$(printf '%s\n%s\n' "$current" "$target" | sort -V | tail -n1)" = "$target" ] \
    || fail "Version ${target} is not newer than the installed one."
  report running "Downloading version ${target}"

  changes="$(repo_git status --porcelain --untracked-files=no)" || fail "The installation's git checkout cannot be read."
  [ -z "$changes" ] || fail "The installation has local changes to tracked files. Commit or discard them first."
  # The branch, so a failed update leaves the checkout as it was; a commit if detached.
  previous="$(repo_git symbolic-ref --quiet --short HEAD || repo_git rev-parse HEAD)"
  repo_git fetch --depth 1 origin "+refs/tags/v${target}:refs/tags/v${target}" \
    || fail "Release v${target} could not be downloaded."

  report running "Backing up the database"
  mkdir -p "$BACKUP_DIR"
  backup="${BACKUP_DIR}/before-v${target}-$(date -u +%Y%m%d%H%M%S).sql"
  (umask 077 && compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$backup") \
    || fail "The database backup failed; nothing was changed."
  # Owned by the checkout's owner, who must be able to restore or delete it without root.
  chown "$(stat -c %u:%g "$REPO_DIR")" "${REPO_DIR}/var" "$BACKUP_DIR" "$backup"

  report running "Downloading the images of version ${target}"
  repo_git checkout --quiet --detach "v${target}" || fail "Could not switch to version ${target}."
  # The running containers are untouched until every image has arrived.
  # shellcheck disable=SC2046
  if ! PHOSON_VERSION="$target" compose pull $(services) updater; then
    repo_git checkout --quiet "$previous"
    fail "The images could not be downloaded; the previous version is still running. See: docker compose logs updater"
  fi

  report running "Restarting services"
  set_version "$target"
  # shellcheck disable=SC2046
  compose up -d --no-build $(services) \
    || fail "Services did not start. A database backup is in var/backups. See: docker compose logs"

  tries=0
  until compose exec -T server python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || fail "The server is not healthy after the update. See: docker compose logs server"
    sleep 2
  done

  ls -1t "$BACKUP_DIR"/*.sql 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
  finished=1
  report succeeded "Updated to version ${target}"

  # A container cannot recreate itself, so a one-off copy of the new updater does it.
  compose run -d --rm --no-deps updater replace || echo "Could not replace the updater service." >&2
}

serve() {
  chown "$SERVER_UID:$SERVER_UID" "$UPDATE_DIR"
  if [ -z "$REPO_DIR" ] || [ ! -d "${REPO_DIR}/.git" ] || [ ! -f "${REPO_DIR}/.env" ]; then
    echo "Updates are off: PHOSON_DIR must be the path of a git checkout with a .env file."
    rm -f "${UPDATE_DIR}/updater.json"
    while :; do sleep 3600; done
  fi
  # An update cut short (a reboot, say) must not look like it is still running.
  if grep -q '"state":"running"' "$STATUS" 2>/dev/null; then
    report failed "The update was interrupted. See: docker compose logs"
  fi
  # A sandbox container left from before moving to the host would never be updated again,
  # and keeps the network access it was created with. Its files stay in the volume.
  if host_sandbox; then
    compose rm --stop --force sandbox || echo "Could not remove the unused sandbox container." >&2
  fi
  # Tells the server that requests will be picked up.
  echo '{"installed":true}' > "${UPDATE_DIR}/updater.json"
  trap 'exit 0' TERM INT
  while :; do
    # A process of its own, so a failed update does not stop the service.
    [ ! -f "$REQUEST" ] || "$0" once || true
    sleep 5 &
    wait $!
  done
}

case "${1:-serve}" in
  once) [ ! -f "$REQUEST" ] || update ;;
  replace) sleep 3 && compose up -d --no-build --no-deps updater ;;
  serve) serve ;;
  *) echo "Unknown command: $1" >&2; exit 2 ;;
esac
