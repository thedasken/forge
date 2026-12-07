# Forge — Foundation

Read [SPEC.md](SPEC.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[CONVENTIONS.md](CONVENTIONS.md), and the [ticket backlog](tickets/README.md).

## Bootstrap workspace

Use Node.js 26.14.0 LTS (`nvm use` if you use nvm) and pnpm 12.26.0
(`npm install --global pnpm@12.26.0` if needed).

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
```

`lint` runs Biome's formatting, lint, and assist checks. Markdown formatting
is disabled to preserve the existing planning documents and avoid unrelated
formatting changes when editing ticket evidence. `typecheck` runs strict
TypeScript on the bootstrap fixture. The workspace reserves `apps/*`
and `packages/*` for the reference application. T01 is the next ticket and
its Fastify decision requires human approval before API foundation work.
