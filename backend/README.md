# Backend development

The development stack is started from the repository root:

```sh
docker compose -f docker-compose.dev.yml up --build
```

Open <http://localhost:8080/> for the Vite frontend and <http://localhost:8080/api/health> for the FastAPI health check. Source changes are mounted into the containers for development reload. Rebuild the images after changing dependencies.

PostgreSQL runs in a separate container with its own persistent development volume. `PORT`, `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` can be configured in the environment. Defaults are for local development only. No worker is started because one has not yet been implemented.

## Initial setup

Apply migrations explicitly and issue a setup code from a trusted terminal:

```sh
docker compose -f docker-compose.dev.yml exec server alembic upgrade head
docker compose -f docker-compose.dev.yml exec server python -m backend.cli
```

The code expires after one hour by default. It is sensitive: do not share it or save it in logs. Use it with `POST /api/setup/complete`; `GET /api/setup/status` reports whether setup is complete. API documentation is available at <http://localhost:8080/api/docs>.

## Authentication

After setup, `POST /api/auth/login` accepts email and password and returns a bearer token valid for 12 hours. Send it in the `Authorization: Bearer <token>` header to `GET /api/auth/me`; `POST /api/auth/logout` revokes that session. Tokens are sensitive credentials. Only their digests are stored in the database.

Profile photo upload, rate limiting, and frontend integration are not implemented. Authentication is not production-ready without abuse protection and TLS.

Stop the stack with `docker compose -f docker-compose.dev.yml down`. This is a local development scaffold without TLS or complete authentication and must not be exposed to the internet or used in production. Production design must preserve the single public port 443 with TLS requirement.
