# Conventions

- Strict TS, no unjustified any or suppression; use Biome and consistent package scripts.
- Prefer named exports, explicit boundaries, small functions, descriptive names; avoid barrel exports except public module/package entrypoints.
- Keep HTTP DTOs, domain models and persistence models distinct; map explicitly when shapes differ.
- Tests assert observable behavior; integration uses isolated real PostgreSQL, never production credentials.
- No secrets, floating production image tags, manual generated-client edits or unapproved scope expansion.
- Each ticket: small reviewable diff, commands and results recorded, docs updated when behavior changes. Do not claim tests passed without running them.

## Testing

Use Vitest for all application and shared package tests. Package test scripts
discover test files recursively within their suite directories. Root
`pnpm test` runs application and shared package suites across the workspace.
The PostgreSQL suite runs separately via `pnpm --filter @forge/api test:integration`.
The disposable T01 spike retains its original runner.

Client tests may import API code across workspace boundaries only for
integration tests. Production client code stays independent of the backend
implementation and uses shared wire contracts and generated operations.

## API declaration checking

The API alone sets `skipLibCheck` because Drizzle ORM's published declaration
files reference optional dialect dependencies and contain type errors under
Forge's compiler settings. Every inherited strict source option still applies
to API code, tests, and configuration. Revisit this exception when updating
Drizzle.
