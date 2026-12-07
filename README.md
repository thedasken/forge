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
skips migrations already in the ledger. The first migration creates the
Tasks table and its pagination index. Run migrations before using Tasks.
API startup never applies migrations.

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
pnpm test
pnpm --filter @forge/api test:integration
pnpm --filter @forge/fastify-spike test
```

The integration suite requires Docker with Compose. It creates a separate
Compose project with generated test credentials, a random loopback port and
its own volume, then removes the project and volume. The development database
can stay running while the suite runs.

## Local web

Run the API and web in separate terminals. Both run directly on Node.js.
The liveness demo works without a running PostgreSQL server. The API still
requires the database settings from its environment example at startup. For
database-backed development, use a local PostgreSQL instance or the Compose
service described above.

```sh
pnpm --filter @forge/web dev
pnpm --filter @forge/web build
pnpm --filter @forge/web preview
pnpm --filter @forge/web test
pnpm --filter @forge/web typecheck
```

Open the URL Vite prints and follow **API health**, or go directly to
`/health`. **Check again** sends a new liveness check. The previous successful
result stays visible during refresh. If the refresh fails, the page labels
that result as historical and reports that current availability is unknown.

Open **Tasks** or go to `/tasks` to add a task, edit its title or completion
status, and delete it after confirmation. The list shows the newest tasks
first with 20 per page. Tasks persist in PostgreSQL. This example has no
authentication and is intended for local use.

Development and local build preview forward same-origin `/api` requests to
`http://127.0.0.1:3000`. Set `FORGE_API_ORIGIN` in the shell that starts Vite
if the API listens elsewhere. This setting stays in the Vite process. Preview
serves the build from `apps/web/dist`. See [frontend architecture](ARCHITECTURE.md#web)
for the organization, dependency choices and query defaults.

Run the pinned shadcn/ui CLI from the web workspace to add components.
For example, to add the official Input and Dialog when a feature needs both:

```sh
cd apps/web
pnpm dlx shadcn@4.24.1 add input dialog
```

The CLI writes component source under `src/components/ui` and installs
dependencies for the selected components. Review the generated files, pin
any new direct dependencies, and run Biome, typecheck and build before
committing the components and updated lockfile.

## HTTP contracts and generated client

`packages/contracts` owns the Zod wire schemas and inferred TypeScript types.
Declare them on Fastify routes with explicit operation IDs and response status
codes so validation, serialization and OpenAPI use the same source. Keep
domain entities and database rows outside the HTTP schemas.

```sh
pnpm contracts:generate
pnpm contracts:check
pnpm --filter @forge/client test
```

Generation boots the Fastify application through `ready()` with an injected
readiness probe and an in-memory Tasks repository. It exports OpenAPI 3.1
and runs Orval without a listening server or database connection. Commit changes to the OpenAPI and client files
in `packages/client/generated` and `packages/client/test/generated` together
with their inputs. Edit the route schemas or generator configuration to change
the output. The consistency check compares generated directories against the
current commit before and after regeneration.

`@forge/client` exports same-origin `/api` request functions and TanStack
Query hooks and options. Success resolves with the parsed JSON body. Empty
204 and 205 responses and HEAD responses resolve with `undefined`. Every
non-2xx response rejects so generated queries and mutations enter their error
state after any configured retries. `ForgeRequestError` from
`@forge/client/errors` exposes a discriminated `failure` with these variants.

- `http` retains the status and includes a code when the body matches the
  shared error schema. Recognized codes use fixed public messages. Unknown
  codes, malformed bodies and unexpected response formats use a generic
  message. Readiness HTTP 503 still sends `{"status":"unavailable"}` and
  reaches consumers as an HTTP error with status 503 and no code.
- `network` covers genuine fetch failures with a fixed message. Cancelling an
  `AbortSignal` during fetch or body reading preserves the signal's reason.
- `invalid-response` retains the status when successful JSON cannot be read.

Fetch uses manual redirect handling, so redirects reject as HTTP failures.
Browsers can conceal the redirect status and return status 0. The transport
never exposes raw error payloads or fetch exceptions. Successful JSON is typed
from OpenAPI, with runtime shape enforcement on the server.

OpenAPI describes wire shapes and representable constraints. It cannot run
normalization, coercion or custom Zod refinements. The test mutation shows
this difference. OpenAPI includes `minLength: 1`, while the runtime trims
first and therefore rejects whitespace-only input. Likewise, an OpenAPI
default can describe a value but cannot apply it. Some Zod constructs can
produce unconstrained schemas during conversion. Check the generated document
and cover any runtime-only rules with route tests.
