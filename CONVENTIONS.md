# Conventions

- Strict TS, no unjustified any or suppression; use Biome and consistent package scripts.
- Prefer named exports, explicit boundaries, small functions, descriptive names; avoid barrel exports except public module/package entrypoints.
- Keep HTTP DTOs, domain models and persistence models distinct; map explicitly when shapes differ.
- Tests assert observable behavior; integration uses isolated real PostgreSQL, never production credentials.
- No secrets, floating production image tags, manual generated-client edits or unapproved scope expansion.
- Each ticket: small reviewable diff, commands and results recorded, docs updated when behavior changes. Do not claim tests passed without running them.

## API declaration checking

The API alone sets `skipLibCheck` because Drizzle ORM's published declaration
files reference optional dialect dependencies and contain type errors under
Forge's compiler settings. Every inherited strict source option still applies
to API code, tests, and configuration. Revisit this exception when updating
Drizzle.
