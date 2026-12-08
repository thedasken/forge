# Conventions

- Strict TS, no unjustified any or suppression; use Biome and consistent package scripts.
- Prefer named exports, explicit boundaries, small functions, descriptive names; avoid barrel exports except public module/package entrypoints.
- Keep HTTP DTOs, domain models and persistence models distinct; map explicitly when shapes differ.
- Tests assert observable behavior; integration uses isolated real PostgreSQL, never production credentials.
- No secrets, floating production image tags, manual generated-client edits.

## Testing

Use Vitest for all application and shared package tests. Package test scripts
discover test files recursively within their suite directories. Root
`pnpm test` runs application and shared package suites across the workspace.
The PostgreSQL suite runs separately via `pnpm --filter @forge/api test:integration`.

Client tests may import API code across workspace boundaries only for
integration tests. Production client code stays independent of the backend
implementation and uses shared wire contracts and generated operations.

## Architecture conventions

`pnpm architecture:check` enforces ARCH-01 to ARCH-13 (see ARCHITECTURE.md).
Adding or changing an entry in `tooling/architecture/exception-registry.ts`, or
weakening a rule in `tooling/architecture`, needs human review: the verifier
cannot enforce that against someone able to edit it.

ARCH-14 is a convention, not an automated check: business logic receives
clocks, identifier generators, randomness and external I/O as explicit
dependencies instead of acquiring them itself. Using `Date`, `Math.random` or a
UUID helper to transform values already in hand is fine.

## API declaration checking

The API alone sets `skipLibCheck` because Drizzle ORM's published declaration
files reference optional dialect dependencies and contain type errors under
Forge's compiler settings. Every inherited strict source option still applies
to API code, tests, and configuration. Revisit this exception when updating
Drizzle.
