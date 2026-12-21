# Phoson Assistant

Self-hosted Phoson Assistant with a FastAPI backend, PostgreSQL, worker, and static web frontend. Nginx serves the web app and API through one local development port (`8080` by default).

## Technical proposal

See the [chat MVP technical proposal](docs/chat-mvp-technical-proposal.md) for scope, verified baseline, security boundaries, and delivery stages, and [implementation progress](docs/progress.md) for the current state.

## Requirements

- Docker Engine and Docker Compose v2 (`docker compose` plugin).

## Quick install (production VPS)

```sh
git clone https://github.com/phoson-lat/Phoson-Assistant.git && cd Phoson-Assistant && ./install.sh
```

Or run the standalone script from the latest release inside an existing clone:

```sh
curl -fsSL https://github.com/phoson-lat/Phoson-Assistant/releases/latest/download/install.sh -o install.sh && chmod +x install.sh && ./install.sh
```

See the [deployment guide](docs/deployment.md) for manual configuration, host-sandbox mode, and backups.

## Start

```sh
docker compose up --build
docker compose exec server alembic upgrade head
docker compose exec server python -m backend.cli
```

Open <http://localhost:8080/>. The API health check is at <http://localhost:8080/api/health>. The setup code issued by the CLI is used with `POST /api/setup/complete`; see [backend development](backend/README.md#initial-setup).

Configure `PORT`, `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` through the environment or `.env`. Set `PHOSON_CREDENTIAL_KEY` before using provider connections or the agent worker; without it, credential storage and the worker stay unavailable. For custom vLLM provider connections, set `PHOSON_VLLM_ALLOWLIST` to a comma-separated list of exact, trusted base URLs, for example `http://vllm:8000/v1`. The server and worker receive this setting. As with Ollama (`PHOSON_OLLAMA_ALLOWLIST`), custom endpoints are rejected unless they exactly match a configured safe allowlist entry; private/loopback endpoints are supported, public and link-local IP targets are rejected. vLLM API keys are optional.

For the development stack with source mounts and hot reload, use `docker compose -f docker-compose.dev.yml up --build` as described in [backend development](backend/README.md).

This Compose configuration is a local development scaffold, not production-ready. Do not expose it to the internet. Production deployments must publish only a single HTTPS port (443) with TLS. PostgreSQL data is stored in the `postgres_data` volume.

Stop with `docker compose down`; remove local data with `docker compose down -v`.
