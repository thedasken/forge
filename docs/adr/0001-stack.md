# ADR 0001 — Foundation stack

Accepted: TypeScript/pnpm, React/Vite/Tailwind/shadcn, React Router, TanStack Query, React Hook Form/Zod, PostgreSQL/Drizzle, REST/OpenAPI/Orval, Docker/Nginx, Copier, Renovate. Fastify is provisional: T01 validates schema integration, encapsulation, injection tests and generated client before approval. Hono remains fallback; changing requires a recorded decision. Prefer pnpm alone over additional monorepo orchestration.

## T01 evidence and recommendation

Recommend approving Fastify for Forge v0.1.0 at the human decision gate.
The spike demonstrated sibling-scoped hooks, repository injection, runtime
request and response enforcement, and offline OpenAPI export feeding
Orval under T00's strict compiler settings. Scoped lifecycle hooks and a
route-level response serializer are a good fit for a Node modular monolith.
The repository port stays independent of the framework. See the
[T01 verification](../../tickets/T01.md#verification-evidence).

| Concern | Fastify spike | Hono fallback |
| --- | --- | --- |
| Composition | `register` creates child scopes that inherit parent hooks and can register their own. The Inject test checks both sibling boundaries. | Compose sub-apps with `route` and scope middleware to sub-apps or matching paths. Inject the repository through a sub-app factory. |
| Runtime contracts | The Zod provider compiles request validators and response serializers from the schemas declared on each route. Invalid output failed with 500 in the spike. | `@hono/zod-openapi` supplies request validation, typed handlers and OpenAPI response descriptions. Runtime response validation would need an explicit parse or response middleware. |
| HTTP tests and export | `inject()` and `ready()` support in-process tests and generation. Swagger must register before the routes. | `app.request()` supports in-process tests using Web APIs. `OpenAPIHono` can export its document directly. Serving on Node adds the Node adapter. |
| Client generation | Orval consumes the generated document. | The same Orval workflow can consume a Hono document. Hono RPC adds little for the approved OpenAPI-based workflow. |

Hono was evaluated from documentation and the Zod OpenAPI implementation.
The spike executed Fastify only. Hono offers a portable Fetch-based API and
direct OpenAPI export. Forge's Node deployment and response enforcement
requirements favor Fastify here. Keep Hono available if the Zod integration
becomes incompatible. [Hono app API](https://hono.dev/docs/api/hono)
· [Hono Node adapter](https://hono.dev/docs/getting-started/nodejs)
· [Hono Zod OpenAPI implementation](https://github.com/honojs/middleware/blob/main/packages/zod-openapi/src/index.ts)

### Integration friction and contract duplication

- Fastify 5 uses Swagger 9 and the Zod provider 7 for the OpenAPI transform
  and request/reply compilers. The provider also needs the `openapi-types`
  peer and Zod's encode/decode support. Apply the Zod type provider in each
  plugin scope for route inference. Keep the compatible set pinned.
  [Swagger compatibility and registration](https://github.com/fastify/fastify-swagger#compatibility)
  · [Zod provider compatibility](https://github.com/turkerdev/fastify-type-provider-zod#zod-compatibility)
- The handwritten transport contract lives in `contracts/http.ts`. Input
  and output both have a `text` field today, with deliberately different
  trim and unknown-key semantics. The independent port model also has a
  `text` field. OpenAPI and Orval repeat transport shapes mechanically.
  There are no handwritten client DTOs. OpenAPI records the length bounds
  but cannot express trimming before checking them. The generated client
  type checks shape; the shared Zod schema and server enforce the runtime rules.
- Orval 8.52 generates Fetch and TanStack Query code with Biome formatting
  and reads the root NodeNext config. Importing `defineConfig` from a
  TypeScript config pulled in declarations with unresolved Faker,
  MCP server and picomatch types. The plain JavaScript CLI config avoids
  that declaration dependency. Strict checking still covers the generated
  TypeScript, routes, tests and frontend hook.
  [Orval output configuration](https://orval.dev/docs/reference/configuration/output/)
- The spike pins `tsx` for executing NodeNext `.js` import specifiers
  against TypeScript sources. pnpm's install policy required an explicit
  build approval for `esbuild@0.28.2`, which is used by the spike tooling.
  The React/TanStack runtime and Node/React declarations are pinned in the
  spike manifest along with the API and generation dependencies.
- The generated Fetch client resolves documented HTTP 400 responses as
  status/data results. Consumers need to inspect status. The spike does
  not establish a general error policy for unexpected statuses, malformed
  JSON, response serialization errors or network failures.
