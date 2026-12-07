# Changelog

## v0.1.0 — Foundation

Prepared for human review.

- Generate an independent fullstack TypeScript workspace with Copier. Choose
  the default minimal foundation or include a PostgreSQL-backed Tasks CRUD.
- Develop with a Fastify modular monolith, React and Vite. Shared Zod HTTP
  contracts feed offline OpenAPI generation and an Orval TanStack Query client.
- Run PostgreSQL in local Compose and run API and web on the host. Deploy
  PostgreSQL, a one-shot Drizzle migration, the API and same-origin Nginx
  with the production Compose reference.
- Maintain exact dependencies, a shared pnpm lockfile and pinned container
  images with separate Renovate policies for Forge and generated applications.
  Refresh both variants' artifacts and validate them with the template and
  production smoke checks.

This is the initial release. There are no breaking changes from an earlier
Forge release.

The reference deployment targets one Docker host. Operators provide access
control, TLS, backups and credential rotation. Keep the unauthenticated Tasks
demo private. Automated template upgrades, shared CI/CD, Kubernetes,
authentication and the advanced verification framework are deferred.

Generate after the tag becomes available on GitHub.

```sh
copier copy --vcs-ref v0.1.0 https://github.com/thedasken/forge.git ../my-app
```

See the [release validation report](docs/release-validation-v0.1.0.md) for
commands, results and verification limits.
