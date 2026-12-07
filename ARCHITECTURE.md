# Architecture

Forge owns the template and its standards; generated applications own business code and deployment. Use a single root Copier configuration with `_subdirectory` pointing to `templates/fullstack-typescript` (verify syntax in T07).

Generated tree: `apps/api`, `apps/web`, `packages/contracts`, root workspace/config/Compose/README. API separates `app.ts` (factory) from `server.ts` (listen and shutdown). Each module contains `domain`, `application` (ports/use cases), `infrastructure` (Drizzle adapter/schema), `interface/http`, and `index.ts` public composition/API. Platform code handles config, DB and HTTP errors.

Dependency rules: domain imports no framework; application depends on domain and its own ports; adapters depend inward; composition root wires dependencies. Cross-module calls only through public application interfaces; no cross-module table access or deep imports. Fastify encapsulation is not a substitute for these rules. Use explicit transactions when a use case needs atomicity; no generic abstractions without a concrete need.

Contracts package owns HTTP Zod schemas, not domain entities or DB rows. Fastify validates input and serializes responses via compatible Zod integration. Export OpenAPI deterministically without listening or requiring a live DB; Orval consumes it and generates client/hooks. Generated artifacts committed, regeneration checked by a clean diff. Never edit generated files. Map domain errors to stable HTTP error schemas; do not leak internals.

Configuration: validate env at startup; local .env ignored, example committed; frontend uses relative /api via Vite proxy locally and Nginx in production. API listens on container interface in production. Separate migration execution from API startup; Compose gates API on successful migration and healthy DB. Graceful shutdown closes DB pool. Liveness independent of DB, readiness checks DB.
