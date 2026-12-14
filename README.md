# Phoson Assistant

Self-hosted Phoson Assistant with a FastAPI backend, PostgreSQL, worker, and static web frontend. Nginx serves the web app and API through one local development port (`8080` by default).

## Technical proposal

See the [chat MVP technical proposal](docs/chat-mvp-technical-proposal.md) for scope, verified baseline, security boundaries, and delivery stages.

## Requirements

- Docker Engine and Docker Compose v2 (`docker compose` plugin).

## Start

```sh
docker compose up --build
```

Open <http://localhost:8080/>. The API health check is at <http://localhost:8080/api/health>.

Configure `PORT`, `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` through the environment or `.env`. For custom vLLM provider connections, set `PHOSON_VLLM_ALLOWLIST` to a comma-separated list of exact, trusted base URLs, for example `http://vllm:8000/v1`. The server and worker receive this setting. As with Ollama, custom endpoints are rejected unless they exactly match a configured safe allowlist entry; private/loopback endpoints are supported, public and link-local IP targets are rejected. vLLM API keys are optional.

This Compose configuration is a local development scaffold, not production-ready. Do not expose it to the internet. Production deployments must publish only a single HTTPS port (443) with TLS. PostgreSQL data is stored in the `postgres_data` volume.

Stop with `docker compose down`; remove local data with `docker compose down -v`.
