# V00 reproduction inputs

These scripts preserve the isolated V00 prototypes. Use the pins and host
requirements in the [baseline](../v0.2-baseline.md). Copy the inputs to
scratch directories before running them.

- Run `node path/to/lifecycle.mjs` from a generated project with pnpm on PATH.
  In a scratch copy of `argv/`, run `pnpm verify --check architecture --json`.
- For the parser experiment, render v0.1.0, install its dependencies and copy
  `graph/dependency-cruiser.exports.cjs` into its root. Copy both graph fixture
  directories into `apps/api/src/modules/`. Use dependency-cruiser 18.9.0 with
  TypeScript 6.0.3 in a separate scratch package and run its binary from the
  generated project. Pass `--config dependency-cruiser.exports.cjs --output-type json apps/web/src apps/api/src packages/client/src packages/contracts/src`.
  Inspect module counts and diagnostic output as well as native exit codes.
- Run `worker-processes.mjs` alongside `worker-child.mjs` in a scratch package
  with `@testcontainers/postgresql@12.2.2` and `pg@8.23.1` installed.
- For the drift probes, render two disposable v0.1.0 example workspaces as
  adjacent directories `probe/` and `repro-full-2/`. Install in `probe/` and
  copy both database scripts to its root. Use a clean shell without ambient
  PostgreSQL or Compose overrides and no project `.env` files. From `probe/`,
  run `node --import ./apps/api/node_modules/tsx/dist/loader.mjs audit-db.mjs`
  then the same command with `audit-upgrade.mjs`. The first probe writes a
  migration in the scratch workspace. The second uses that migration and
  the untouched sibling migration history. Both provision disposable Compose
  projects.
