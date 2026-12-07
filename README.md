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

## API foundation

Run `pnpm --filter @forge/api start` from the repository root. The API binds
to `127.0.0.1:3000` by default and emits structured JSON logs through Fastify.
Set `HOST`, `PORT`, and `LOG_LEVEL` in the process environment to override the
defaults. `SHUTDOWN_TIMEOUT_MS` sets the shutdown deadline in whole
milliseconds and defaults to `30000`. Valid values are 1 through 2147483647.

For a local file, copy `apps/api/.env.example` to `apps/api/.env`
and run `pnpm --filter @forge/api exec node --import tsx --env-file=.env src/server.ts`.
Use `PORT=0` to let the OS choose a free port, which is reported in the startup log.

- `GET /api/health/live` returns 200 with `{"status":"ok"}` while the API serves requests.
- `GET /api/health/ready` returns 200 with `{"status":"ok"}` when its injected probe succeeds,
  or 503 with `{"status":"unavailable"}` when it fails. The T02 entry point supplies
  an always-ready probe. T03 will connect readiness to PostgreSQL.

On SIGINT or SIGTERM, Fastify drains in-flight requests before closing
resources. Repeated signals share the original deadline. If draining or
cleanup exceeds that deadline, the process exits with status 1.

Run `pnpm --filter @forge/api test` to run Vitest. It discovers test files
recursively within the API workspace. Run
`pnpm --filter @forge/fastify-spike test` for the T01 regression suite.
