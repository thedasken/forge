# Forge — Foundation

Read [SPEC.md](SPEC.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[CONVENTIONS.md](CONVENTIONS.md), and the [ticket backlog](tickets/README.md).

## Bootstrap workspace

Use Node.js 26.14.0 LTS (`nvm use` if you use nvm) and pnpm 12.26.0
(`npm install --global pnpm@12.26.0` if needed).

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
```

`lint` runs Biome's formatting, lint, and assist checks. Markdown formatting
is disabled to preserve the existing planning documents and avoid unrelated
formatting changes when editing ticket evidence. `typecheck` checks the
workspace tooling and the T01 spike with the root config, then runs the
`typecheck` script in each workspace package that defines one. Application
compiler configs inherit the T00 strict compiler rules.

## Local API and PostgreSQL

Copy `apps/api/.env.example` to `apps/api/.env`. Set `POSTGRES_DB` and
`POSTGRES_USER` to names for your local database and role. Generate a local
password (for example with `openssl rand -hex 24`) and set
`POSTGRES_PASSWORD`. The environment file is ignored by Git. Change
`POSTGRES_PORT` if port 5432 is in use.

```sh
docker compose --env-file apps/api/.env up -d --wait
pnpm --filter @forge/api db:migrate
pnpm --filter @forge/api start
```

Compose runs PostgreSQL on loopback and stores its data in a named volume.
The API runs as a local Node.js process and reads the same environment file.
It binds to `127.0.0.1:3000` by default. Override `HOST`, `PORT`, and
`LOG_LEVEL` in the environment. `PORT=0` asks the OS for a free port, which
Fastify reports in its startup log.

Run `pnpm --filter @forge/api db:generate` after changing the application
schema and commit the generated SQL and metadata in `apps/api/drizzle`.
Run `db:migrate` explicitly to apply pending migrations. Repeating the command
skips migrations already in the ledger. The foundation has zero application
tables, so the first run creates only Drizzle's migration ledger. API startup
does not run migrations.

- `GET /api/health/live` returns 200 with `{"status":"ok"}` while the API serves requests.
- `GET /api/health/ready` returns 200 with `{"status":"ok"}` when PostgreSQL answers,
  or 503 with `{"status":"unavailable"}` if the probe fails or reaches its deadline.
  `DB_READINESS_TIMEOUT_MS` defaults to 1000 ms and covers checkout and query.
  `DB_CONNECTION_TIMEOUT_MS` defaults to 5000 ms and controls how long the pool
  waits for a connection, independently of the readiness deadline. After a
  readiness timeout, the outstanding checkout settles before another probe
  can start. `DB_POOL_MAX` defaults to 10 connections for the application pool.

On SIGINT or SIGTERM, Fastify drains in-flight requests and closes the pool.
Repeated signals share the original shutdown deadline.
`SHUTDOWN_TIMEOUT_MS` defaults to 30000 and accepts whole milliseconds from 1
through 2147483647. If draining or cleanup exceeds the deadline, the process
exits with status 1.

```sh
pnpm --filter @forge/api test
pnpm --filter @forge/api test:integration
pnpm --filter @forge/fastify-spike test
```

The integration suite requires Docker with Compose. It creates a separate
Compose project with generated test credentials, a random loopback port and
its own volume, then removes the project and volume. The development database
can stay running while the suite runs.
