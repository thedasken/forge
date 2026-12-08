import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Synthetic, Tasks-independent projects for rule-level tests. Real
// dependency-cruiser analysis runs on them; only the sources are small.

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const tsconfig = json({
  compilerOptions: { module: "NodeNext", strict: true },
});
const webTsconfig = json({
  compilerOptions: {
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "react-jsx",
    paths: { "@/*": ["./src/*"] },
  },
});

export const baseFiles: Record<string, string> = {
  "apps/api/package.json": json({
    name: "@fx/api",
    dependencies: {
      "@forge/contracts": "workspace:*",
      fastify: "1.0.0",
      zod: "1.0.0",
      "pure-lib": "1.0.0",
    },
    devDependencies: { vitest: "1.0.0", "dev-only": "1.0.0" },
  }),
  "apps/api/tsconfig.json": tsconfig,
  "apps/api/src/app.ts": `import { alpha } from "./modules/alpha/index.js";
import { config } from "./platform/config.js";
export const app = [alpha, config];
`,
  "apps/api/src/server.ts": `import { app } from "./app.js";
import { repository } from "./modules/alpha/infrastructure/repository.js";
export const server = [app, repository];
`,
  "apps/api/src/app.test.ts": `import { test } from "vitest";
import { app } from "./app.js";
import { fake } from "./modules/alpha/testing/fake.js";
test("app", () => [app, fake]);
`,
  "apps/api/src/platform/config.ts": `import { z } from "zod";
export const config = z.string();
`,
  "apps/api/src/platform/database/schema.ts": `export { table } from "../../modules/alpha/infrastructure/schema.js";
`,
  "apps/api/src/testing/fixture.ts": `import { app } from "../app.js";
export const fixture = app;
`,
  "apps/api/src/modules/alpha/domain/entity.ts": `import { pure } from "pure-lib";
export const entity = pure;
`,
  "apps/api/src/modules/alpha/domain/entity.test.ts": `import { test } from "vitest";
import { entity } from "./entity.js";
import { fake } from "../testing/fake.js";
test("entity", () => [entity, fake]);
`,
  "apps/api/src/modules/alpha/application/port.ts": `import type { entity } from "../domain/entity.js";
export type Port = { read(): typeof entity };
`,
  "apps/api/src/modules/alpha/application/service.ts": `import { entity } from "../domain/entity.js";
import type { Port } from "./port.js";
export const service = (port: Port) => [entity, port];
`,
  "apps/api/src/modules/alpha/infrastructure/schema.ts": `export const table = "alpha";
`,
  "apps/api/src/modules/alpha/infrastructure/repository.ts": `import { beta } from "../../beta/index.js";
import type { Port } from "../application/port.js";
import { entity } from "../domain/entity.js";
import { table } from "./schema.js";
export const repository: Port & { beta: unknown } = {
  read: () => entity,
  beta: [beta, table],
};
`,
  "apps/api/src/modules/alpha/interface/http/routes.ts": `import { contract } from "@forge/contracts";
import Fastify from "fastify";
import { config } from "../../../../platform/config.js";
import { service } from "../../application/service.js";
export const routes = [contract, Fastify, config, service];
`,
  "apps/api/src/modules/alpha/index.ts": `export { service as alpha } from "./application/service.js";
export { routes } from "./interface/http/routes.js";
`,
  "apps/api/src/modules/alpha/testing/fake.ts": `import type { Port } from "../application/port.js";
export const fake: Port = { read: () => 1 as never };
`,
  "apps/api/src/modules/beta/application/api.ts": `export const publicThing = 1;
export const hidden = 2;
`,
  "apps/api/src/modules/beta/infrastructure/internal.ts": `export const internal = 3;
`,
  "apps/api/src/modules/beta/index.ts": `export { publicThing as beta } from "./application/api.js";
`,
  "apps/web/package.json": json({
    name: "@fx/web",
    dependencies: {
      "@forge/client": "workspace:*",
      "@forge/contracts": "workspace:*",
      react: "1.0.0",
    },
    devDependencies: { vitest: "1.0.0" },
  }),
  "apps/web/tsconfig.json": webTsconfig,
  "apps/web/src/main.tsx": `import { Routes } from "./app/routes";
export const main = Routes;
`,
  "apps/web/src/app/routes.tsx": `import { One } from "@/features/one/one-page";
import { two } from "@/features/two";
import { client } from "@forge/client";
export const Routes = [One, two, client];
`,
  "apps/web/src/features/one/one-page.tsx": `import { Button } from "@/components/ui/button";
import { contract } from "@forge/contracts";
import { hidden } from "./hidden";
export const One = [Button, contract, hidden];
`,
  "apps/web/src/features/one/hidden.ts": `export const hidden = 1;
`,
  "apps/web/src/features/two/index.ts": `export { Two as two } from "./two-page";
`,
  "apps/web/src/features/two/two-page.tsx": `import { helper } from "@/lib/helper";
import { secret } from "./secret";
export const Two = [helper, secret];
`,
  "apps/web/src/features/two/secret.ts": `export const secret = 1;
`,
  "apps/web/src/components/ui/button.tsx": `import { helper } from "@/lib/helper";
export const Button = helper;
`,
  "apps/web/src/lib/helper.ts": `import react from "react";
export const helper = react;
`,
  "apps/web/test/routes.test.tsx": `import { test } from "vitest";
import { Routes } from "@/app/routes";
test("routes", () => Routes);
`,
  "packages/contracts/package.json": json({
    name: "@forge/contracts",
    exports: "./src/index.ts",
    dependencies: { zod: "1.0.0" },
  }),
  "packages/contracts/tsconfig.json": tsconfig,
  "packages/contracts/src/index.ts": `import { z } from "zod";
export const contract = z.string();
`,
  "packages/client/package.json": json({
    name: "@forge/client",
    exports: { ".": "./generated/client.ts", "./errors": "./src/transport.ts" },
    dependencies: { "@forge/contracts": "workspace:*" },
    devDependencies: { vitest: "1.0.0" },
  }),
  "packages/client/tsconfig.json": tsconfig,
  "packages/client/src/transport.ts": `export const request = () => globalThis.fetch("/api");
`,
  "packages/client/generated/client.ts": `import { contract } from "@forge/contracts";
import { request } from "../src/transport.js";
export const client = [contract, request];
`,
  "packages/client/test/client.test.ts": `import { test } from "vitest";
import { client } from "../generated/client.js";
test("client", () => client);
`,
};

const packages = [
  "fastify",
  "zod",
  "pure-lib",
  "vitest",
  "dev-only",
  "react",
  "axios",
  "ky",
  "@tanstack/query",
  "undeclared-lib",
  "drizzle-orm",
  "drizzle-orm/pg-core",
  "zod/v4",
];

function stub(root: string, name: string) {
  const directory = join(root, "node_modules", ...name.split("/"));
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    json({ name, version: "1.0.0", main: "index.js" }),
  );
  writeFileSync(join(directory, "index.js"), "module.exports = {};\n");
}

export interface Project {
  root: string;
  dispose(): void;
}

/** Writes the base project, then applies overrides (null deletes a file). */
export function createProject(
  overrides: Record<string, string | null> = {},
  install = true,
): Project {
  const root = mkdtempSync(join(tmpdir(), "forge-architecture-"));
  const files = { ...baseFiles };
  for (const [path, content] of Object.entries(overrides)) {
    if (content === null) delete files[path];
    else files[path] = content;
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  writeFileSync(
    join(root, "ARCHITECTURE.md"),
    "# Architecture\n\n## Architecture exceptions\n",
  );
  if (install) {
    for (const name of packages) stub(root, name);
    // Workspace packages are linked like a pnpm install does.
    for (const consumer of ["apps/api", "apps/web", "packages/client"]) {
      for (const [name, target] of [
        ["contracts", "packages/contracts"],
        ["client", "packages/client"],
      ] as const) {
        if (consumer === target) continue;
        const link = join(root, consumer, "node_modules", "@forge", name);
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(join(root, target), link, "dir");
      }
    }
  }
  return {
    root,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function copyProject(project: Project): Project {
  const root = mkdtempSync(join(tmpdir(), "forge-architecture-"));
  cpSync(project.root, root, { recursive: true, verbatimSymlinks: true });
  return {
    root,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
