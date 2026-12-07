# Forge v0.1.0 release validation

Candidate `29870ffaf443ed030d20e942a50bf6abbe47c496` was verified from a clean
checkout on Linux amd64 with Node.js 26.14.0, pnpm 12.26.0, Copier 9.19.1,
Docker Engine 29.10.1 and Compose v5.8.1. Paths under `apps/` and `packages/`
refer to `templates/fullstack-typescript/`. All ten Foundation tickets passed human review. Tagging and
publication await separate approval.

## Specification traceability

| Requirement | Implementation | Evidence and result | Limit |
| --- | --- | --- | --- |
| F01 — Pinned compatible Node LTS, pnpm workspaces, strict TS, Biome and committed lockfile | `.nvmrc`, `package.json.jinja`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.json`, `biome.json` | Automated frozen install, lint and recursive typecheck passed in both variants. Manual release-index check identified Node 26.14.0 as Lithium LTS. Compatibility research at selection is recorded in [T00](../tickets/T00.md) and [ADR 0001](adr/0001-stack.md). | The API skips checking upstream declaration files as documented in [CONVENTIONS.md](../CONVENTIONS.md). |
| F02 — Fastify modular monolith, hexagonal modules, DI, PostgreSQL and Drizzle | `apps/api/src/app.ts.jinja`, `server.ts.jinja`, `src/modules/`, `src/platform/database/`, `drizzle/` | Manual inspection confirmed wiring and inward Tasks dependencies. Automated unit and real PostgreSQL integration tests passed. Compose replay left the migration ledger unchanged. [T01](../tickets/T01.md) records the approved backend decision. | Module boundaries are reviewed in source. |
| F03 — Shared Zod HTTP types, route-exported OpenAPI and Orval TanStack Query client | `packages/contracts/src/`, `apps/api/tooling/export-openapi.ts.jinja`, `packages/client/{orval.config.mjs,generated,src}` | Manual inspection traced the shared schemas through Fastify and the generated client. Both variants passed two offline regenerations with byte-identical tracked artifacts. Shared contract fixtures matched across variants. | OpenAPI describes wire shapes. Runtime normalization such as trimming is covered by schema and application tests. |
| F04 — React, Vite, Tailwind, shadcn/ui, React Router, TanStack Query, React Hook Form and Zod | `apps/web/{package.json,vite.config.ts,components.json,src,test}` | Manual source review and automated component tests, production builds and Chromium navigation passed. | Browser smoke exercised headless Chromium. |
| F05 — Host development, PostgreSQL Compose, production API/Nginx/DB, same-origin proxy and SPA fallback | `compose.yaml`, `compose.prod.yaml`, `Dockerfile`, `deployment/nginx.conf`, `apps/web/vite.config.ts` | Local procedure and production smoke below passed for both variants. Production inspection found no API, migration or DB host bindings. | Single-host reference on Linux amd64. |
| F06 — Copier prompts, minimal default, metadata and independent Git | `copier.yml`, generated `.copier-answers.yml`, `tooling/smoke-template.sh` | Automated generation rejected an invalid name and verified source/revision, name and both variant values. Both variants initialized independent Git repositories with no remotes. The interactive prompt check accepted the name and defaulted to minimal. Metadata contains only the source, revision and generation answers. | Generation used a committed local source. The canonical tag is pending approval. |
| F07 — Optional Tasks CRUD and bounded pagination | `apps/api/src/modules/tasks`, `apps/api/drizzle/0000_tasks.sql`, `packages/contracts/src/tasks.ts`, `apps/web/src/features/tasks` | Workspace and real-DB tests passed for UUIDs, timestamps, title normalization and bounds, default completion, invalid/missing requests and deterministic limit/offset pages. Production exercised HTTP create/list/get/update/delete with 201/200/204, 400 and 404. Minimal omitted Tasks source, contracts, migration, table, API and navigation and displayed the fallback at `/tasks`. | The demo has no authentication. Offset pages can shift when other requests insert or delete records. |
| F08 — Unit, PostgreSQL integration and smoke coverage and root checks | `package.json.jinja`, workspace test files, `apps/api/integration/`, `tooling/smoke-*.sh` | Automated template and production suites passed. Counts and commands are below. | Browser coverage is a production smoke check. |
| F09 — Platform and generated documentation and independent Renovate policies | [Forge README](../README.md), `README.md.jinja`, both `renovate.json` files | Manual README and architecture review, strict validation and local extraction passed. | Forge refreshes the rendered lockfile explicitly. Hosted PR creation and Renovate lockfile writes were outside local extraction. |

## Commands and acceptance results

| Type and command | Actual result |
| --- | --- |
| Automated · `tooling/refresh-template.sh --lockfile` twice | Shared lockfile resolved, both frozen installs and offline contract generations succeeded, and shared fixtures matched. Both runs left the tree clean. |
| Automated · `tooling/smoke-template.sh` | Fresh independent Copier outputs. Both passed `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @forge/api test:integration`, `pnpm build` and two `pnpm contracts:check` runs. Minimal passed 30 workspace and 7 PostgreSQL tests. Full passed 44 workspace and 9 PostgreSQL tests. Generated Git worktrees stayed clean. |
| Manual procedure, scripted · generated README local startup commands | Both variants ran development PostgreSQL in separate disposable Compose projects, applied migrations and started Fastify and Vite on loopback. Curl received 200 from direct and proxied liveness/readiness and from Vite's `/health`. |
| Automated · `tooling/smoke-production.sh` | Both variants built production images, started with fresh volumes and passed the runtime assertions below. Playwright 1.65.2 launched Chromium 159.0.8154.6. A separate intentionally broken migration exited 1, blocked API startup and kept SQL and credentials out of the diagnostic. |
| Automated · `renovate-config-validator --no-global --strict renovate.json templates/fullstack-typescript/renovate.json` | Renovate 45.20.1 accepted both repository configurations. |
| Automated · `LOG_LEVEL=debug renovate --platform=local --dry-run=extract` in Forge and both fresh generated directories | Forge reported 60 dependency entries and each generated app reported 58, including internal workspace references and repeated pins. Forge extracted API, web, client and contract manifests linked to `templates/fullstack-typescript/pnpm-lock.yaml`. The Copier root manifest yielded Biome, TypeScript, Node and pnpm. Both configs found the Node and Nginx Dockerfile images and the PostgreSQL image in both Compose files with tags and digests, Node in `.nvmrc` and pnpm in the Dockerfile. Forge also found Copier and Playwright. Both generated apps extracted the five plain manifests, Node and pnpm from the root manifest, and their shared `pnpm-lock.yaml`. |

For local startup, generate with
`copier copy --defaults --vcs-ref "$revision" --data project_name=local-app --data include_example="$example" "$source" "$destination"`
with `example=false` and `example=true` into separate empty directories. After
`pnpm install --frozen-lockfile`, use local-only credentials, a unique
Compose project and `POSTGRES_PORT=0` for
`docker compose -p "$project" --env-file apps/api/.env up -d --wait --wait-timeout 45`.
Read the assigned port with
`docker compose -p "$project" --env-file apps/api/.env port postgres 5432`.
Set that port in the API env file and use `PORT=0` for the API.
Run `pnpm --filter @forge/api db:migrate` and
`pnpm --filter @forge/api start`. Point `FORGE_API_ORIGIN` at the logged API
address for `pnpm --filter @forge/web dev --host 127.0.0.1 --port 0`.
Use `curl -fsS` to check `/api/health/live` and `/api/health/ready` on both
origins and `/health` on Vite. Stop the processes and remove the disposable
project with `docker compose -p "$project" --env-file apps/api/.env down --volumes --timeout 2`.

Production smoke verified same-origin browser requests, direct navigation and
reload, immutable static assets, liveness 200 and readiness 503 during
database failure, and readiness recovery without API replacement. A stopped
API returned a gateway error while Nginx continued serving the SPA. Replacing
the API restored proxying with the same Nginx container. The API exited 0 on
stop and closed its PostgreSQL sessions. Migration replay preserved a ledger
of zero entries in minimal and one in full. Full retained the edited task
after container recreation. Both retained a database marker on their volume.
Inspections confirmed non-root API, migration and frontend services,
read-only root filesystems, dropped capabilities, no privilege escalation,
Nginx tmpfs mount restrictions, no seeded dotenv secrets in final images and the 1 MiB
request-body boundary. Disposable Compose resources and smoke-built images
were cleaned up. The platform source tree stayed clean.

Extraction verifies discovery and lockfile association. Forge uses
`skipArtifactsUpdate` because Renovate cannot render the Copier root manifest.
Run the refresh script before merging dependency changes. Plain generated
workspaces use Renovate's normal pnpm artifact handling. See Forge's README
for pins that require manual updates. [Official configuration options](https://docs.renovatebot.com/configuration-options/) ·
[Official schema](https://docs.renovatebot.com/renovate-schema.json) ·
[Local extraction](https://docs.renovatebot.com/modules/platform/local/) ·
[Configuration validator](https://docs.renovatebot.com/config-validation/)

The initial extraction found that extending the npm file matcher does not
make it parse `package.json.jinja`. Narrow regex managers replaced that
matcher. The initial template smoke found that Biome would reformat a
numeric-only Copier revision and the generated Renovate JSON. The generated
JSON now follows Biome formatting, and the answers file keeps Copier's
formatting. An intermediate artifact option failed strict validation and
was corrected to the supported `skipArtifactsUpdate`.

[Earlier T08 evidence](../tickets/T08.md) documents additional deployment
observations and image-size comparisons. This run exercised recovery after API
replacement without asserting that Docker assigned a different IP, and did
not time individual Nginx upstream read or send timeouts.
