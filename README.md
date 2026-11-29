# Phoson Assistant

Esqueleto inicial self-hosted con Docker Compose. Incluye un servidor FastAPI mínimo, un proceso worker inactivo, PostgreSQL con volumen persistente y una web estática servida en contenedor separado. Nginx actúa como proxy de entrada y publica un solo puerto (`8080` por defecto): `/` sirve la web y `/api/` reenvía al backend.

## Requisitos

- Docker Engine y Docker Compose v2 (plugin `docker compose`).

## Arranque

```sh
docker compose up --build
```

Abrir <http://localhost:8080/>. Comprobar la API en <http://localhost:8080/api/health> (debe responder `{"status":"ok"}`).

Se puede cambiar el puerto publicado con `PORT`, y configurar `POSTGRES_DB`, `POSTGRES_USER` y `POSTGRES_PASSWORD` mediante el entorno o un archivo `.env`. Los valores por defecto son únicamente para desarrollo local. **No expongas esta versión a internet ni la uses en producción:** todavía no tiene HTTPS, autenticación ni onboarding seguro. El objetivo de producción es un único puerto 443 con TLS y renovación mediante TLS-ALPN-01, aún sin implementar ni validar. Los datos de PostgreSQL se almacenan en el volumen Compose `postgres_data`.

## Alcance actual

Esto es infraestructura de arranque, no una implementación de agentes: el worker solo permanece vivo y no consume trabajos; no hay esquema ni conexión de aplicación a PostgreSQL, migraciones, cola, autenticación ni lógica de producto. La web es una página estática sin framework. El prefijo `/api/` del proxy se elimina al reenviar, por lo que `/api/health` llega al servidor como `/health`.

Para detener: `docker compose down`. Para borrar también los datos locales: `docker compose down -v`.
