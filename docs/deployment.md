# Phoson Assistant — Deployment Guide (Closed Beta)

This guide deploys Phoson Assistant on a Linux VPS with Docker Compose, a public domain, and automatic TLS via Caddy on port **443**.

## Prerequisites

- A Linux server with Docker Engine and Docker Compose v2.
- A domain name (e.g., `assistant.example.com`) whose DNS `A` / `AAAA` record points to the server.
- Inbound TCP and UDP port **443** open in the firewall. (No other public port is required.)

## 1. Configure environment variables

Create a `.env` file in the repository root with strong secrets. Production Compose refuses to start if required variables are missing.

```bash
# Public domain served by Caddy on port 443
PHOSON_DOMAIN=assistant.example.com

# Strong PostgreSQL password
POSTGRES_PASSWORD=$(openssl rand -hex 24)

# Fernet key used to encrypt provider credentials and integration secrets
PHOSON_CREDENTIAL_KEY=$(python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")

# Shared secret between worker and sandbox
SANDBOX_SECRET=$(openssl rand -hex 32)
```

Optional variables:

- `SANDBOX_ALLOW_ROOT=false` — allow root execution inside the sandbox (always requires user approval per call).
- `SANDBOX_OFFLINE=false` — set to `true` when running the sandbox without internet access.
- `PHOSON_AGENT_MAX_ITERATIONS=0` — max model calls per run (`0` = unlimited).
- `PHOSON_TOOL_BUDGET=8000` — when the tool definitions weigh more tokens than this, connected servers' tools are left out until the agent searches for them with `discover` (`0` = always send all).
- `PHOSON_AGENT_RUN_TIMEOUT=3600` — max seconds per run.

## 2. Start the stack

```bash
docker compose up -d --build
```

The `migrate` service runs `alembic upgrade head` automatically before `server` and `worker` start.

## 3. Complete initial setup

Generate the one-time setup code inside the running server container:

```bash
docker compose exec server backend setup-code
```

Open `https://<PHOSON_DOMAIN>` in your browser, enter the setup code, create the administrator account, and connect your first model provider.

## Optional: Host-sandbox mode (run the agent on the host)

By default, the agent runs inside the isolated `sandbox` container. If you explicitly want the agent to run commands directly on the host machine while keeping the rest of the stack in Docker:

1. Start `sandbox/server.py` directly on the host (prefer a dedicated unprivileged user):

   ```bash
   SANDBOX_HOME=/path/to/agent-home \
   SANDBOX_INTERNAL_SECRET="<same SANDBOX_SECRET from .env>" \
   SANDBOX_HOST_MODE=true \
   SANDBOX_BIND_HOST=0.0.0.0 \
   SANDBOX_PORT=8765 \
   python3 sandbox/server.py
   ```

   `SANDBOX_HOST_MODE=true` preserves the host `PATH` so tools installed on the host are available.
   Restrict port `8765` to the Docker bridge / localhost with your firewall; never expose it to the public internet.

2. In `.env`, point the worker to the host:

   ```bash
   SANDBOX_URL=http://host.docker.internal:8765
   ```

3. Restart only the required services (without starting the `sandbox` container):

   ```bash
   docker compose up -d --no-deps worker server
   docker compose stop sandbox
   ```

**What host mode gives up.** Commands run as that user, with its files (including `.env` and the keys in it) and without the isolation or the agent's browser. Updates do not restart the host runner: restart it yourself after each one. Settings shows a warning while this mode is on.

To go back to the container, first stop the host runner, however it was started. A runner left on port 8765 accepts the same secret, so commands in the container could still reach the host through it.

```sh
sudo systemctl disable --now phoson-sandbox   # installed as a service
kill "$(cat .sandbox.pid)" && rm .sandbox.pid # started by install.sh without systemd
ss -ltnp | grep 8765                          # must print nothing; also stop any runner you started by hand
```

Then set `SANDBOX_URL=http://sandbox:8765` and `SANDBOX_ALLOW_ROOT=false` in `.env`, copy any files you want from the host workspace into the `sandbox_home` volume, and run `docker compose up -d`.

## GitHub events without a public address

A server that GitHub cannot reach (a home machine, a VPS behind NAT) can receive webhooks through a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). `install.sh` offers it when no domain is configured. To enable it later, set this in `.env` and start the stack:

```sh
COMPOSE_PROFILES=tunnel
```

```sh
docker compose up -d
```

The tunnel forwards only `/api/webhooks/*`; the app and its login stay private. It needs no account, and Phoson points your GitHub App's webhook at the tunnel's address, again whenever that address changes (within about 30 seconds).

Limits: Cloudflare offers Quick Tunnels for testing, without an uptime guarantee. Events sent while the tunnel is down or before the new address is registered are not retried by GitHub; redeliver them from the app's settings (**Advanced → Recent Deliveries**). For a permanent setup use a public domain.

To disable it, empty `COMPOSE_PROFILES`, run `docker compose --profile tunnel rm -sf tunnel`, and set the webhook URL you want in the GitHub App's settings.

## Updating

Settings → About shows the installed version and checks GitHub for a newer release. **Update** backs up the database to `var/backups` (the last three are kept), switches the checkout to the release tag, pulls its images and restarts the stack. The app is unavailable for a few minutes and running agent tasks are interrupted.

The `updater` service does this. It mounts the Docker socket, which amounts to root on the server: it publishes no ports and accepts only a version number newer than the installed one. Remove the service from `compose.yaml` if you prefer to update by hand.

It needs `PHOSON_DIR` (the absolute path of the checkout) and `PHOSON_VERSION` in `.env`; `./install.sh` writes both. Installations made before this feature run `git pull && ./install.sh` once, keeping the existing `.env`. An update from About leaves the checkout on the release tag: run `git switch main` before pulling by hand.

In host-sandbox mode the runner on the host is not restarted; after an update run `sudo systemctl restart phoson-sandbox`.

If an update fails, the reason is shown in About and in `docker compose logs updater`. A failed download changes nothing. A failure after the restart is not rolled back, because migrations may have run: restore the backup before returning to the previous version.

## Backups

Back up the PostgreSQL database and the named Docker volumes:

- `postgres_data` (database: users, agents, tasks, conversations, approvals, usage records)
- `avatar_data` (user avatars)
- `attachments_data` (uploaded and agent-shared files)
- `sandbox_home` (agent workspace files when using the container sandbox)

Keep `PHOSON_CREDENTIAL_KEY` backed up separately; without it, encrypted provider keys and integration secrets cannot be decrypted.

## Known limitations (beta)

- Single administrator account per installation.
- Rate limiting is in-memory per API process (suitable for the single-replica beta deployment).
- The `Channels` page is still a preview.
- Container sandbox egress filtering (blocking private ranges / cloud metadata) is not yet enforced by default.
