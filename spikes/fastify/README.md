# Disposable Fastify spike

The spike is preserved as T01 evidence. To run it, use a checkout or
worktree at `3265d14` and run these commands from that revision’s root
with its pinned Node and pnpm versions:

```sh
pnpm install --frozen-lockfile
pnpm --filter @forge/fastify-spike generate
pnpm --filter @forge/fastify-spike test
pnpm typecheck
pnpm lint
git diff --exit-code -- spikes/fastify/generated
```

`POST /api/notes` validates and trims a note, invokes the injected
`NoteRepository`, and serializes the result. `GET /api/status` runs in a
sibling plugin. Each registers its own response hook. The Inject suite
checks the HTTP responses, hook scope and repository calls.

`generate` boots the same app factory with a repository that throws if called.
It waits for `ready()`, writes the route-derived OpenAPI document, closes the app
and runs Orval. There is no listen step or database connection. Regenerate
both files in `generated/` together after changing routes or schemas.

`web/use-spike.ts` is a frontend hook for a React consumer under a TanStack
`QueryClientProvider`. It validates form input using the shared schema and
calls the generated query and mutation hooks. The fetch transport uses
same-origin `/api` URLs. The Inject suite executes the generated client and
query options with a TanStack `QueryClient` and an in-process fetch substitute.
The spike has no mounted browser UI.

See [T01](../../tickets/T01.md) for verification and
[ADR 0001](../../docs/adr/0001-stack.md) for the comparison and recommendation.
