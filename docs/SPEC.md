# Forge v0.1.0 — Foundation

Status: approved scope. Fastify is approved as the backend framework for Forge v0.1.0 following T01 review. See [ADR 0001](docs/adr/0001-stack.md). Repository: thedasken/forge.

## Goal

Generate an independent, runnable fullstack TypeScript application from a versioned template, with or without a sample Tasks CRUD. No AI agent is required to use it.

## Requirements

- F01: Node LTS, pnpm workspaces, strict TypeScript, Biome; pin compatible versions and commit lockfiles. Verify official compatibility before selecting versions.
- F02: Fastify modular monolith, hexagonal modules, explicit dependency injection; PostgreSQL and Drizzle migrations.
- F03: Shared Zod HTTP schemas, OpenAPI generated from registered routes, Orval-generated TanStack Query client. No duplicate handwritten transport types.
- F04: React, Vite, Tailwind, shadcn/ui, React Router, TanStack Query, React Hook Form with Zod.
- F05: Local applications run outside Docker; Compose starts PostgreSQL. Production Compose runs API, Nginx web and database; same-origin /api proxy, SPA fallback, no database public port in production.
- F06: Copier asks project name and include_example (boolean, default false). Generated project has independent Git lifecycle and Copier answers metadata. No secrets in answers. Both variants build and run.
- F07: Optional Tasks CRUD: UUID, title (trimmed 1–120 chars), completed (default false), createdAt, updatedAt. Create/list/get/update/delete; list bounded (default 20, max 100, offset), deterministic ordering; 201/200/204, 400 invalid input, 404 missing task. No authentication; demo only, not public production-ready.
- F08: Unit, real PostgreSQL integration and smoke tests; no advanced verification framework yet. Basic lint/typecheck/test/build commands at root.
- F09: README documents prerequisites, generation, local setup, migrations, tests and production startup. Renovate config for Forge; generated projects receive independent dependency config.

## Acceptance

Generate both variants from a clean checkout/tag into empty directories; install with frozen lockfile; lint, typecheck, test and build; start local DB, migrate and run API/web; exercise CRUD through HTTP for example variant; run production Compose and verify web, API and persistence after restart. Minimal variant has no Tasks routes, tables or UI. No manual source edits. Document commands and actual results. Release only after all tickets accepted.

## Out of scope

Authentication, Kubernetes, shared CI/CD, harness, skills, ICM, advanced architecture enforcement, automated template upgrades, E2E browser suite, generic repositories, CQRS, event bus. Basic Copier metadata prepares future lifecycle work; no upgrade guarantee yet.
