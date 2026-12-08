# Architecture

Forge owns the template and its standards; generated applications own business code and deployment. Use a single root Copier configuration with `_subdirectory` pointing to `templates/fullstack-typescript` with no generation tasks.

Generated tree: `apps/api`, `apps/web`, `packages/contracts`, `packages/client`, and application workspace configuration, Compose and documentation. API separates `app.ts` (factory) from `server.ts` (listen and shutdown). Each module contains `domain`, `application` (ports/use cases), `infrastructure` (Drizzle adapter/schema), `interface/http`, and `index.ts` public composition/API. Platform code handles config, DB and HTTP errors.

Dependency rules: domain imports no framework; application depends on domain and its own ports; adapters depend inward; composition root wires dependencies. Cross-module calls only through public application interfaces; no cross-module table access or deep imports. Fastify encapsulation is not a substitute for these rules. Use explicit transactions when a use case needs atomicity; no generic abstractions without a concrete need.

Contracts package owns HTTP Zod schemas, not domain entities or DB rows. Fastify validates input and serializes responses via compatible Zod integration. Export OpenAPI deterministically without listening or requiring a live DB; Orval consumes it and generates client/hooks. Commit generated artifacts with their sources. Verification compares the current artifact inventory and bytes with two independent offline generations from the current worktree. Never edit generated files. Map domain errors to stable HTTP error schemas; do not leak internals.

Configuration: validate env at startup; local .env ignored, example committed; frontend uses relative /api via Vite proxy locally and Nginx in production. API listens on container interface in production. Separate migration execution from API startup; Compose gates API on successful migration and healthy DB. Graceful shutdown closes DB pool. Liveness independent of DB, readiness checks DB.

## Template variants

The template is the only application source tree. Copier omits sample-only
directories and files through the root exclusion rules. The two variants share
their package manifests, workspace lockfile, health and database infrastructure,
and contract test fixture. Conditional files handle the module registration,
schema entry point and navigation. Copier chooses the pre-generated OpenAPI and
client files for each variant and copies them verbatim. It also chooses either
the Tasks migration journal or an empty Drizzle-generated journal.

`spikes/fastify`, ADRs, tickets and platform documentation remain in Forge.
Generated projects commit their own Copier metadata and initialize their own
Git history. The generated projects own their application changes.

## Tasks

`apps/api/src/modules/tasks` owns the example business feature. The domain
model uses `Date` timestamps and enforces a trimmed title of 1–120 characters.
It rejects null bytes, which PostgreSQL cannot store in a text column.
A new task defaults to incomplete. A patch must supply a title or a
completion state. The application use cases call these rules for every
write, assign UUIDs and timestamps, bound pagination and report missing
tasks through an application error.

```text
Fastify Tasks routes → Tasks use cases → Task domain
                              ↓
                       TaskRepository port
                              ↑
                   Drizzle Tasks repository → PostgreSQL
```

`server.ts` injects the Drizzle adapter into the module and passes the
configured use cases to `buildApp`. The app factory registers the module's
HTTP plugin under `/api`. HTTP tests and offline contract export can
supply an in-memory repository. The Drizzle adapter maps rows explicitly
and uses a single statement for each update or delete. A partial update
writes only the supplied fields and keeps `updatedAt` monotonic if writes
race. The module owns its table and index, exposed to Drizzle Kit through
the platform schema entry point. Production application startup and
migration execution remain separate.

| Method and path | Success |
| --- | --- |
| `POST /api/tasks` | `201` with the created task |
| `GET /api/tasks` | `200` with `items` and `hasMore` |
| `GET /api/tasks/:id` | `200` with the requested task |
| `PATCH /api/tasks/:id` | `200` with the updated task |
| `DELETE /api/tasks/:id` | `204` with an empty body |

List requests take `limit` (default 20, range 1–100) and `offset`
(default zero). PostgreSQL orders by `createdAt DESC, id ASC`. The use case requests
one extra row from the adapter to determine `hasMore`. Offset pages reflect the
current data and can shift when other requests insert or delete tasks.
The HTTP adapter converts timestamps to ISO 8601 strings and uses the
shared `BAD_REQUEST` (400) and `NOT_FOUND` (404) error codes. The wire schemas
live in `packages/contracts/src/tasks.ts`.

Tasks-specific code lives in the API module, the web feature and the
contracts file. Registration in the API and web shells, schema
aggregation, migration artifacts and generated contracts are the
integration points for T07.

The `tasks_title_non_blank` check requires at least one character outside
PostgreSQL's POSIX whitespace class. JavaScript's `trim()` in the domain
interprets Unicode whitespace separately. The
`tasks_updated_at_gte_created_at` check enforces timestamp order for writes
from any database client.

## Web

In `apps/web/src`, `app/` owns routes, the shell and the QueryClient.
`features/health/` owns the liveness UI. Reusable shadcn/ui primitives live
in `components/ui/`. The health route calls `useGetLiveness` from
`@forge/client`, which uses the existing Fetch transport. HTTP schemas and
public error messages come from `@forge/contracts`. Frontend code imports
these packages through their public exports.

TanStack Query owns server state. Queries are immediately stale and stay in
cache for five minutes after the last observer leaves. Stale queries refetch
on mount and network reconnect. Window focus does not refetch. Queries and
mutations have automatic retries disabled so failures surface promptly and
mutation retries require an explicit choice. Features can override defaults
when their behavior calls for it.

The liveness page shows a loading message for its first request and retains
the last successful result during refresh. A failed refresh keeps that result
visible as history and reports that current availability is unknown. A
successful retry confirms availability again.

`features/tasks/` owns the Tasks page and form. Generated Orval hooks supply
the list and mutations. On mutation success the page invalidates all Tasks
list pages and the affected detail query when applicable. It retains the
last list during a refresh and offers retry after a list failure. The form
retains a failed submission for manual retry. A synchronous guard and
disabled controls keep a pending action from being submitted again. The
delete control requires a separate inline confirmation with focus on
Cancel. The page compares validated form values with the values captured
when editing began and validates the changed fields with
`updateTaskRequest`. An edit only writes fields the user changed. This
preserves concurrent changes to other fields. If two writers change the
same field, the last write wins.

Use React Hook Form with `zodResolver`. For forms that submit API data, import
the request schema from `@forge/contracts` so validation and normalization
remain shared. The form under `test/forms/` uses a local schema for fixture-only
data and checks invalid input and normalized submission.

`pnpm --filter @forge/web typecheck` checks three configurations. The main
`tsconfig.json` includes browser source and Vite client types.
`tsconfig.node.json` checks `vite.config.ts` with Node types.
`tsconfig.test.json` extends the browser configuration for component tests
and lets explicit Vitest imports supply the runner types. All three inherit
the root strict options.

| Choice | Reason |
| --- | --- |
| React 19.3.1, TanStack Query 5.108.6 and Zod 4.6.7 | Match the client and contracts workspaces so the provider, generated hooks and schemas share compatible runtimes. |
| Vite 8.4.1 and React plugin 6.3.1 | The plugin declares a Vite 8 peer range. Both support the pinned Node version. The web TypeScript config inherits the root strict options and adds browser libraries, the JSX transform and bundler resolution. [Vite guide](https://vite.dev/guide/) |
| Tailwind CSS and its Vite plugin 4.3.5, shadcn CLI 4.24.1 | The plugin declares Vite 8 support. The pinned CLI targets the New York registry through `components.json`. The app uses shared semantic CSS tokens, `tw-animate-css` for registry animation utilities, and the registry Button API with the focused Radix Slot package. `cn` and class-variance-authority provide class composition and variants. Lucide supplies the refresh icon and icons for registry components. [shadcn/ui manual installation](https://ui.shadcn.com/docs/installation/manual) |
| React Router 8.5.3 | Its peer range includes the pinned React and React DOM. Browser routing supports direct links to features and a fallback page. |
| React Hook Form 7.93.0 and resolvers 7.0.12 | The resolver's peer ranges cover the pinned form library and Zod 4. The integration uses Zod's normalized output as form submission data. |
| Vitest 5.1.2, jsdom 31.0.1 and Testing Library | Vitest matches the existing application suites. jsdom supports the pinned Node version, and Testing Library exercises route navigation and forms through accessible roles and user events. |

## Production deployment

Both variants use the same Dockerfile and standalone `compose.prod.yaml`.
The Dockerfile compiles the API and contracts and installs the API's
production workspace dependencies from the shared lockfile. The runtime
image uses the official pinned Node.js bookworm-slim base, including its
bundled npm. Node runs directly for the server and the separate Drizzle
migration entry point. The frontend image serves the Vite output with non-root Nginx.

Compose waits for PostgreSQL health, migration success and Fastify readiness
in that order. Nginx is the only service with a host port. It serves the SPA
and proxies the original `/api` URI to Fastify on the Compose network.
The reference binds to loopback and leaves TLS termination and access control
to the operator. Generated project documentation covers rollout, persistent
volumes and failure behavior.

Application containers have read-only root filesystems, drop all Linux
capabilities and disable privilege escalation. Nginx uses a bounded tmpfs
for its PID and temporary buffers. PostgreSQL retains its upstream entrypoint
permissions for persistent storage initialization. Nginx and Fastify share a
1 MiB request body limit, and Fastify leaves proxy trust disabled.
