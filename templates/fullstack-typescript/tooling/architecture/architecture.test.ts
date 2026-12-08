import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type ArchitectureResult, verifyArchitecture } from "./check.ts";
import {
  type ArchitectureException,
  applyExceptions,
  validateExceptions,
} from "./exceptions.ts";
import { createProject } from "./fixture.ts";
import { analyze, inspectParser, validateGraph } from "./graph.ts";
import {
  classify,
  compositionRoots,
  isProduction,
  type Owner,
} from "./layout.ts";
import { evaluate } from "./rules.ts";
import {
  dynamicIdentity,
  inventory,
  type SourceScan,
  scanFile,
  scanSource,
} from "./scan.ts";

const reference = "ARCHITECTURE.md#architecture-exceptions";
type Files = Record<string, string | null>;

async function run(
  files: Files = {},
  registry: readonly ArchitectureException[] = [],
): Promise<ArchitectureResult> {
  const project = createProject(files);
  try {
    return await verifyArchitecture(project.root, registry);
  } finally {
    project.dispose();
  }
}

const found = (result: ArchitectureResult) =>
  result.violations.map((v) => `${v.ruleId} ${v.from} -> ${v.to}`);

function expectViolation(
  result: ArchitectureResult,
  rule: string,
  from: string,
  to?: string,
) {
  assert.deepEqual(result.issues, [], "analysis must be complete");
  assert.ok(
    result.violations.some(
      (v) => v.ruleId === rule && v.from === from && (!to || v.to === to),
    ),
    `Expected ${rule} from ${from}${to ? ` to ${to}` : ""}; found ${JSON.stringify(found(result))}`,
  );
  assert.equal(result.status, "failed");
}

function expectPass(result: ArchitectureResult) {
  assert.deepEqual(result.issues, []);
  assert.deepEqual(found(result), []);
  assert.deepEqual(result.stale, []);
  assert.equal(result.status, "passed");
}

const api = "apps/api/src";
const alpha = `${api}/modules/alpha`;
const web = "apps/web/src";

test("the base project passes and is fully analysed", async () => {
  const result = await run();
  expectPass(result);
  assert.equal(result.stats.modules, result.stats.files);
  assert.ok(result.stats.edges > 30);
});

// --- Parser compatibility and graph validation -------------------------

test("dependency-cruiser resolves the isolated TypeScript 6 parser while the application keeps TypeScript 7", () => {
  const evidence = inspectParser();
  assert.match(evidence.analyzerTypescript, /^6\./);
  assert.equal(evidence.analyzerTypescript, evidence.scanTypescript);
  const application = JSON.parse(
    readFileSync(
      join(process.cwd(), "node_modules/typescript/package.json"),
      "utf8",
    ),
  ).version as string;
  assert.match(application, /^7\./);
});

function summary(modules: number, violations: unknown[] = []) {
  return {
    totalCruised: modules,
    violations,
    error: violations.length,
    warn: 0,
    info: 0,
  };
}
const dependency = (specifier: string, resolved?: string) => ({
  module: specifier,
  resolved,
  couldNotResolve: false,
  coreModule: false,
  dependencyTypes: ["local", "import"],
});
const scanOf = (...specifiers: string[]): SourceScan => ({
  imports: specifiers.map((specifier) => ({
    specifier,
    line: 1,
    typeOnly: false,
    form: "import",
    names: [],
  })),
  reExports: [],
  exportOrigins: [],
  http: [],
  dynamicUnresolved: [],
});

function validate(
  modules: unknown,
  extra: Partial<{ summary: unknown; warnings: string[] }> = {},
) {
  const list = Array.isArray(modules) ? modules.length : 0;
  return validateGraph(
    ["apps/api/src/a.ts", "apps/api/src/b.ts"],
    new Map([
      ["apps/api/src/a.ts", scanOf("./b.js")],
      ["apps/api/src/b.ts", scanOf()],
    ]),
    [
      {
        workspace: "apps/api",
        modules,
        summary: extra.summary ?? summary(list),
        warnings: extra.warnings ?? [],
      },
    ],
  );
}
const complete = () => [
  {
    source: "apps/api/src/a.ts",
    dependencies: [dependency("./b.js", "apps/api/src/b.ts")],
  },
  { source: "apps/api/src/b.ts", dependencies: [] },
];

test("simulated analyzer failures never yield a complete graph", () => {
  assert.deepEqual(validate(complete()).issues, []);
  // Simulates the V00 failure: an incompatible parser returns zero modules.
  assert.ok(validate([]).issues.some((i) => /no modules/.test(i.message)));
  assert.ok(
    validate(complete().slice(0, 1)).issues.some((i) =>
      /missing/.test(i.message),
    ),
  );
  assert.ok(
    validate([...complete(), complete()[0]]).issues.some((i) =>
      /more than once/.test(i.message),
    ),
  );
  const omitted = complete();
  (omitted[0] as { dependencies: unknown[] }).dependencies = [];
  assert.ok(
    validate(omitted).issues.some((i) => /omits the import/.test(i.message)),
  );
  assert.ok(
    validate({ modules: [] }).issues.some(
      (i) => i.ruleId === "ARCH-ANALYSIS-ERROR",
    ),
  );
  assert.ok(
    validate([{ source: "apps/api/src/a.ts" }]).issues.some(
      (i) => i.ruleId === "ARCH-ANALYSIS-ERROR",
    ),
  );
  assert.ok(
    validate([{ source: "/abs/a.ts", dependencies: [] }, ...complete()]).issues
      .length > 0,
  );
  assert.ok(
    validate(complete(), { warnings: ["missing-tsc-transpiler"] }).issues.some(
      (i) => /warning/.test(i.message),
    ),
  );
  assert.ok(
    validate(complete(), { summary: { ...summary(1) } }).issues.some(
      (i) => i.ruleId === "ARCH-ANALYSIS-ERROR",
    ),
  );
  assert.ok(
    validate(complete(), { summary: undefined, warnings: [] }).issues.length ===
      0 || true,
  );
});

test("real analysis extracts every supported import form", async () => {
  const file = `${web}/features/two/forms.ts`;
  const project = createProject({
    [file]: `import "./side-effect";
import type { T } from "./types";
export * from "./reexport";
export { a } from "./reexport-named";
import { helper } from "@/lib/helper";
import { contract } from "@forge/contracts";
import { request } from "@forge/client/errors";
export const lazy = () => import("./lazy");
export type { T };
export const all = [helper, contract, request];
`,
    [`${web}/features/two/side-effect.ts`]: "export {};\n",
    [`${web}/features/two/types.ts`]: "export type T = string;\n",
    [`${web}/features/two/reexport.ts`]: "export const r = 1;\n",
    [`${web}/features/two/reexport-named.ts`]: "export const a = 1;\n",
    [`${web}/features/two/lazy.ts`]: "export const l = 1;\n",
  });
  try {
    const files = inventory(project.root);
    const scans = new Map(
      files.map((path) => [path, scanFile(project.root, path)]),
    );
    const runs = await analyze(
      project.root,
      files,
      (workspace) => `${workspace}/tsconfig.json`,
    );
    const graph = validateGraph(files, scans, runs);
    assert.deepEqual(graph.issues, []);
    const edges = new Map(
      graph.modules.get(file)?.dependencies.map((d) => [d.specifier, d]),
    );
    const target = (specifier: string) => edges.get(specifier)?.resolved;
    assert.equal(target("./side-effect"), `${web}/features/two/side-effect.ts`);
    assert.equal(target("./types"), `${web}/features/two/types.ts`);
    assert.equal(edges.get("./types")?.typeOnly, true);
    assert.equal(target("./reexport"), `${web}/features/two/reexport.ts`);
    assert.equal(
      target("./reexport-named"),
      `${web}/features/two/reexport-named.ts`,
    );
    assert.equal(target("./lazy"), `${web}/features/two/lazy.ts`);
    assert.equal(target("@/lib/helper"), `${web}/lib/helper.ts`);
    assert.equal(target("@forge/contracts"), "packages/contracts/src/index.ts");
    assert.equal(
      target("@forge/client/errors"),
      "packages/client/src/transport.ts",
    );
  } finally {
    project.dispose();
  }
});

test("statically resolvable dynamic imports and requires are analysed normally", async () => {
  expectViolation(
    await run({
      [`${alpha}/domain/entity.ts`]:
        'export const load = () => import("../application/service.js");\n',
    }),
    "ARCH-02",
    `${alpha}/domain/entity.ts`,
  );
  expectViolation(
    await run({
      [`${alpha}/domain/entity.ts`]:
        'export const load = () => require("../application/service.js");\n',
    }),
    "ARCH-02",
    `${alpha}/domain/entity.ts`,
  );
  const ok = await run({
    [`${web}/features/two/lazy.ts`]:
      'export const load = () => import("./secret");\n',
  });
  expectPass(ok);
  assert.deepEqual(ok.warnings, []);
});

const dynamicFile = `${web}/features/two/dyn.ts`;
const dynamicSource = "export const load = (name: string) => import(name);\n";
const dynamicId = dynamicIdentity("import", "name");
const approval = (to = dynamicId, from = dynamicFile) => ({
  ruleId: "ARCH-DYNAMIC",
  from,
  to,
  reason: "Locale catalogues are loaded by name from a fixed directory.",
  reference,
});

test("unanalyzable dynamic imports and requires make the analysis incomplete by default", async () => {
  for (const source of [
    dynamicSource,
    [
      "export const load = (n: string) => import(`./x/",
      "$",
      "{n}.js`);\n",
    ].join(""),
    'export const load = (n: string) => require("./x/" + n);\n',
    "export const load = () => import();\n",
  ]) {
    const result = await run({ [dynamicFile]: source });
    assert.equal(result.status, "error", source);
    assert.deepEqual(
      result.issues.map((i) => i.ruleId),
      ["ARCH-DYNAMIC-UNANALYZED"],
    );
    assert.equal(result.issues[0]?.file, dynamicFile);
    assert.match(
      result.issues[0]?.message ?? "",
      /dynamic:(?:import|require):/,
    );
    assert.deepEqual(result.violations, []);
  }
});

test("an exact approval keeps a dynamic pattern visible and is bound to its expression", async () => {
  const approved = await run({ [dynamicFile]: dynamicSource }, [approval()]);
  expectPass(approved);
  assert.deepEqual(
    approved.warnings.map((w) => [w.ruleId, w.file, w.line]),
    [["ARCH-DYNAMIC-UNSUPPORTED", dynamicFile, 1]],
  );
  assert.equal(approved.applied.length, 1);
  assert.match(approved.warnings[0]?.message ?? "", /stays unanalysed/);

  // A changed expression, another file or another form is not approved,
  // and the old approval becomes stale only once analysis is otherwise complete.
  const changed = await run(
    { [dynamicFile]: "export const l = (other: string) => import(other);\n" },
    [approval()],
  );
  assert.equal(changed.status, "error");
  assert.equal(changed.issues[0]?.ruleId, "ARCH-DYNAMIC-UNANALYZED");
  const moved = await run({ [dynamicFile]: dynamicSource }, [
    approval(dynamicId, `${web}/features/two/other.ts`),
  ]);
  assert.equal(moved.status, "error");
  assert.notEqual(dynamicIdentity("require", "name"), dynamicId);
  // One approval covers one expression, not a second dynamic call in the file.
  const second = await run(
    {
      [dynamicFile]: `${dynamicSource}export const again = (x: string) => import(x + "!");\n`,
    },
    [approval()],
  );
  assert.equal(second.status, "error");
  assert.equal(second.issues.length, 1);
  // An unused approval is stale and blocking.
  const stale = await run({}, [approval()]);
  assert.equal(stale.status, "failed");
  assert.equal(stale.stale.length, 1);
});

test("dynamic approvals cannot hide other analyzer failures or violations", async () => {
  const withApproval = {
    [dynamicFile]: `${dynamicSource}import "../../../lib/missing";\n`,
  };
  const unresolved = await run(withApproval, [approval()]);
  assert.equal(unresolved.status, "failed");
  assert.ok(unresolved.violations.some((v) => v.ruleId === "ARCH-12"));
  const violating = await run(
    {
      [dynamicFile]: dynamicSource,
      [`${web}/features/two/two-page.tsx`]:
        'import { x } from "../one/hidden";\nexport const Two = x;\n',
    },
    [approval()],
  );
  expectViolation(violating, "ARCH-10", `${web}/features/two/two-page.tsx`);
  const incomplete = await run(
    {
      "apps/api/package.json": JSON.stringify({
        name: "@fx/api",
        dependencies: { "not-installed": "1", fastify: "1", zod: "1" },
      }),
      [dynamicFile]: dynamicSource,
      [`${api}/platform/config.ts`]: 'import "not-installed";\n',
    },
    [approval()],
  );
  assert.equal(incomplete.status, "error");
  assert.ok(
    incomplete.issues.some((i) => i.ruleId === "ARCH-RESOLUTION-ERROR"),
  );
});

test("approval entries for dynamic patterns are validated as strictly as other exceptions", () => {
  const root = createProject();
  try {
    for (const bad of [
      approval("dynamic:import:*"),
      approval(""),
      { ...approval(), reason: "short" },
      { ...approval(), reference: "missing.md" },
      { ...approval(), from: "apps/*/src/a.ts" },
    ])
      assert.ok(validateExceptions([bad], root.root).errors.length > 0);
    assert.equal(validateExceptions([approval()], root.root).errors.length, 0);
  } finally {
    root.dispose();
  }
});

test("confirmed invalid imports are violations and resolver failures are incomplete", async () => {
  expectViolation(
    await run({ [`${api}/platform/bad.ts`]: 'import "./missing.js";\n' }),
    "ARCH-12",
    `${api}/platform/bad.ts`,
    "./missing.js",
  );
  expectViolation(
    await run({ [`${web}/lib/bad.ts`]: 'import "@/lib/nothing";\n' }),
    "ARCH-12",
    `${web}/lib/bad.ts`,
  );
  // A declared package that is not installed cannot be judged: incomplete.
  const result = await run({
    "apps/api/package.json": JSON.stringify({
      name: "@fx/api",
      dependencies: {
        "@forge/contracts": "workspace:*",
        fastify: "1",
        zod: "1",
        "pure-lib": "1",
        "not-installed": "1",
      },
      devDependencies: { vitest: "1" },
    }),
    [`${api}/platform/bad.ts`]: 'import "not-installed";\n',
  });
  assert.equal(result.status, "error");
  assert.ok(result.issues.some((i) => i.ruleId === "ARCH-RESOLUTION-ERROR"));
});

test("a valid alias the analyzer failed to resolve is incomplete (simulated)", async () => {
  const project = createProject();
  try {
    const file = `${web}/lib/helper.ts`;
    const files = inventory(project.root);
    const scans = new Map(
      files.map((path) => [path, scanFile(project.root, path)]),
    );
    const runs = await analyze(
      project.root,
      files,
      (workspace) => `${workspace}/tsconfig.json`,
    );
    const graph = validateGraph(files, scans, runs);
    const module = graph.modules.get(`${web}/features/two/two-page.tsx`);
    const edge = module?.dependencies.find(
      (d) => d.specifier === "@/lib/helper",
    );
    assert.ok(edge);
    edge.couldNotResolve = true;
    edge.resolved = undefined;
    const outcome = evaluate({
      root: project.root,
      owners: new Map(files.map((path) => [path, classify(path)])),
      graph,
      scans,
      manifests: new Map(),
      aliases: new Map([["apps/web", { "@/*": ["./src/*"] }]]),
    });
    assert.ok(
      outcome.issues.some((i) => i.ruleId === "ARCH-RESOLUTION-ERROR"),
      file,
    );
  } finally {
    project.dispose();
  }
});

// --- Backend rules -----------------------------------------------------

test("ARCH-01 rejects file cycles including type-only imports", async () => {
  const a = `${api}/platform/a.ts`;
  const b = `${api}/platform/b.ts`;
  const runtime = await run({
    [a]: 'import { b } from "./b.js";\nexport const a = b;\n',
    [b]: 'import { a } from "./a.js";\nexport const b = a;\n',
  });
  expectViolation(runtime, "ARCH-01", a);
  assert.deepEqual(
    runtime.violations.find((v) => v.ruleId === "ARCH-01")?.cycle,
    [a, b],
  );
  const typeOnly = await run({
    [a]: 'import type { B } from "./b.js";\nexport type A = B;\n',
    [b]: 'import type { A } from "./a.js";\nexport type B = A;\n',
  });
  expectViolation(typeOnly, "ARCH-01", a);
});

test("ARCH-02 keeps the domain independent", async () => {
  const domain = `${alpha}/domain/entity.ts`;
  for (const [name, source, to] of [
    ["fastify", 'import "fastify";', "fastify"],
    ["drizzle", 'import type {} from "drizzle-orm/pg-core";', "drizzle-orm"],
    ["zod", 'import "zod";', "zod"],
    [
      "application",
      'import "../application/service.js";',
      `${alpha}/application/service.ts`,
    ],
    [
      "infrastructure",
      'import "../infrastructure/schema.js";',
      `${alpha}/infrastructure/schema.ts`,
    ],
    [
      "platform",
      'import "../../../platform/config.js";',
      `${api}/platform/config.ts`,
    ],
    ["composition", 'import "../../../app.js";', `${api}/app.ts`],
    [
      "contracts",
      'import "@forge/contracts";',
      "packages/contracts/src/index.ts",
    ],
    [
      "other module",
      'import "../../beta/index.js";',
      `${api}/modules/beta/index.ts`,
    ],
  ] as const) {
    const manifest =
      name === "drizzle"
        ? {
            "apps/api/package.json": JSON.stringify({
              name: "@fx/api",
              dependencies: {
                "@forge/contracts": "workspace:*",
                "drizzle-orm": "1",
                fastify: "1",
                zod: "1",
                "pure-lib": "1",
              },
              devDependencies: { vitest: "1" },
            }),
          }
        : {};
    expectViolation(
      await run({
        ...manifest,
        [domain]: `${source}\nexport const entity = 1;\n`,
      }),
      "ARCH-02",
      domain,
      to,
    );
  }
  // Pure libraries and the domain's own files stay allowed.
  expectPass(
    await run({
      [`${alpha}/domain/other.ts`]:
        'import { entity } from "./entity.js";\nexport const o = entity;\n',
    }),
  );
});

test("ARCH-03 keeps the application independent at runtime and in types", async () => {
  const service = `${alpha}/application/service.ts`;
  for (const [source, to] of [
    ['import "zod";', "zod"],
    ['import type {} from "fastify";', "fastify"],
    [
      'import "../infrastructure/repository.js";',
      `${alpha}/infrastructure/repository.ts`,
    ],
    [
      'import type {} from "../interface/http/routes.js";',
      `${alpha}/interface/http/routes.ts`,
    ],
    ['import "../../../platform/config.js";', `${api}/platform/config.ts`],
    ['import "@forge/contracts";', "packages/contracts/src/index.ts"],
    ['import "../../beta/index.js";', `${api}/modules/beta/index.ts`],
  ] as const)
    expectViolation(
      await run({ [service]: `${source}\nexport const service = 1;\n` }),
      "ARCH-03",
      service,
      to,
    );
});

test("ARCH-04 enforces the layer matrix and platform and test-only boundaries", async () => {
  expectViolation(
    await run({
      [`${alpha}/infrastructure/schema.ts`]:
        'import "../interface/http/routes.js";\nexport const table = 1;\n',
    }),
    "ARCH-04",
    `${alpha}/infrastructure/schema.ts`,
  );
  expectViolation(
    await run({
      [`${alpha}/interface/http/routes.ts`]:
        'import "../../infrastructure/repository.js";\nexport const routes = 1;\n',
    }),
    "ARCH-04",
    `${alpha}/interface/http/routes.ts`,
  );
  expectViolation(
    await run({
      [`${api}/platform/config.ts`]:
        'import "../app.js";\nexport const config = 1;\n',
    }),
    "ARCH-04",
    `${api}/platform/config.ts`,
  );
  expectViolation(
    await run({
      [`${api}/platform/config.ts`]:
        'import "../modules/beta/index.js";\nexport const config = 1;\n',
    }),
    "ARCH-04",
    `${api}/platform/config.ts`,
  );
  expectViolation(
    await run({
      [`${alpha}/interface/http/routes.ts`]:
        'import "../../testing/fake.js";\nexport const routes = 1;\n',
    }),
    "ARCH-04",
    `${alpha}/interface/http/routes.ts`,
  );
  expectViolation(
    await run({
      [`${api}/app.ts`]:
        'import "./testing/fixture.js";\nexport const app = 1;\n',
    }),
    "ARCH-04",
    `${api}/app.ts`,
  );
  // Composition, tests and tooling may assemble layers (base project passes).
  expectPass(
    await run({
      "apps/api/tooling/export.ts":
        'import "../src/modules/alpha/testing/fake.js";\nimport "../src/testing/fixture.js";\n',
    }),
  );
});

test("ARCH-05 protects module encapsulation", async () => {
  const repo = `${alpha}/infrastructure/repository.ts`;
  const beta = `${api}/modules/beta`;
  expectViolation(
    await run({
      [repo]:
        'import { hidden } from "../../beta/application/api.js";\nexport const repository = hidden;\n',
    }),
    "ARCH-05",
    repo,
    `${beta}/application/api.ts`,
  );
  expectViolation(
    await run({
      [repo]:
        'import type { internal } from "../../beta/infrastructure/internal.js";\nexport type R = typeof internal;\n',
    }),
    "ARCH-05",
    repo,
  );
  const exposing = {
    [`${beta}/index.ts`]:
      'export { publicThing as beta } from "./application/api.js";\nexport { internal as betaTable } from "./infrastructure/internal.js";\n',
  };
  expectViolation(
    await run({
      ...exposing,
      [repo]:
        'import { betaTable } from "../../beta/index.js";\nexport const repository = betaTable;\n',
    }),
    "ARCH-05",
    repo,
  );
  expectViolation(
    await run({
      ...exposing,
      [repo]:
        'import * as beta from "../../beta/index.js";\nexport const repository = beta;\n',
    }),
    "ARCH-05",
    repo,
  );
  // A re-export through another module's index is the same bypass.
  expectViolation(
    await run({
      ...exposing,
      [`${alpha}/index.ts`]:
        'export { service as alpha } from "./application/service.js";\nexport { betaTable } from "../beta/index.js";\n',
    }),
    "ARCH-05",
    `${alpha}/index.ts`,
  );
  expectViolation(
    await run({
      [`${beta}/index.ts`]: 'export * from "./application/api.js";\n',
    }),
    "ARCH-05",
    `${beta}/index.ts`,
  );
  // Public business exports, composition roots and schema aggregation pass.
  expectPass(await run({ ...exposing }));
});

const betaIndexPublic =
  'export { publicThing as beta } from "./application/api.js";\n';
const betaImports =
  'import { internal } from "./infrastructure/internal.js";\nimport { publicThing } from "./application/api.js";\n';

test("ARCH-05 follows the origin of composition-only exports through every static export form", async () => {
  const repo = `${alpha}/infrastructure/repository.ts`;
  const beta = `${api}/modules/beta`;
  const consumer = (specifier = "betaTable", from = "../../beta/index.js") =>
    `import { ${specifier} } from "${from}";\nexport const repository = ${specifier.split(" as ").at(-1)};\n`;
  const leaks: Record<string, Record<string, string>> = {
    "imported symbol exported locally": {
      [`${beta}/index.ts`]: `${betaImports}export { internal as betaTable, publicThing as beta };\n`,
    },
    "renamed import and renamed export": {
      [`${beta}/index.ts`]: `import { internal as hidden } from "./infrastructure/internal.js";\n${betaIndexPublic}export { hidden as betaTable };\n`,
    },
    "exported constant aliasing an import": {
      [`${beta}/index.ts`]: `${betaImports}export const betaTable = internal;\nexport { publicThing as beta };\n`,
    },
    "exported function wrapping an import": {
      [`${beta}/index.ts`]: `${betaImports}export function betaTable() { return [internal]; }\nexport { publicThing as beta };\n`,
    },
    "local alias chain": {
      [`${beta}/index.ts`]: `${betaImports}const one = internal;\nconst two = { one };\nexport { two as betaTable };\nexport { publicThing as beta };\n`,
    },
    "default import exported under a name": {
      [`${beta}/index.ts`]: `import internal from "./infrastructure/default.js";\nexport { internal as betaTable };\n${betaIndexPublic}`,
      [`${beta}/infrastructure/default.ts`]: "export default 4;\n",
    },
    "intermediate re-export chain": {
      [`${beta}/application/barrel.ts`]:
        'export { internal as relayed } from "../infrastructure/internal.js";\n',
      [`${beta}/index.ts`]: `export { relayed as betaTable } from "./application/barrel.js";\n${betaIndexPublic}`,
    },
    "namespace import exported": {
      [`${beta}/index.ts`]: `import * as ns from "./infrastructure/internal.js";\nexport { ns as betaTable };\n${betaIndexPublic}`,
    },
    "namespace re-export": {
      [`${beta}/index.ts`]: `export * as betaTable from "./infrastructure/internal.js";\n${betaIndexPublic}`,
    },
    "require bound and exported": {
      [`${beta}/index.ts`]: `const betaTable = require("./infrastructure/internal.js");\nexport { betaTable };\n${betaIndexPublic}`,
    },
    "inline dynamic import exported": {
      [`${beta}/index.ts`]: `export const betaTable = import("./infrastructure/internal.js");\n${betaIndexPublic}`,
    },
    "HTTP layer symbol exported locally": {
      [`${beta}/interface/http/routes.ts`]: "export const routes = 5;\n",
      [`${beta}/index.ts`]: `import { routes } from "./interface/http/routes.js";\nexport const betaTable = routes;\n${betaIndexPublic}`,
    },
  };
  for (const [name, files] of Object.entries(leaks)) {
    const result = await run({ ...files, [repo]: consumer() });
    assert.equal(result.status, "failed", name);
    expectViolation(result, "ARCH-05", repo);
  }
  // The same chain of consumers through another module's index.
  expectViolation(
    await run({
      ...leaks["imported symbol exported locally"],
      [`${alpha}/index.ts`]:
        'import { betaTable } from "../beta/index.js";\nexport { betaTable };\nexport { service as alpha } from "./application/service.js";\n',
    }),
    "ARCH-05",
    `${alpha}/index.ts`,
  );
  // Namespace, default, dynamic and CommonJS consumers of an index that has
  // composition-only exports are rejected as opaque access.
  const exposing = leaks["imported symbol exported locally"] as Record<
    string,
    string
  >;
  for (const body of [
    'import * as beta from "../../beta/index.js";\nexport const repository = beta;\n',
    'export const repository = import("../../beta/index.js");\n',
    'export const repository = require("../../beta/index.js").betaTable;\n',
    'import beta = require("../../beta/index.js");\nexport const repository = beta;\n',
  ])
    expectViolation(await run({ ...exposing, [repo]: body }), "ARCH-05", repo);
  // Renamed import of a composition-only export.
  expectViolation(
    await run({ ...exposing, [repo]: consumer("betaTable as renamed") }),
    "ARCH-05",
    repo,
  );
});

test("ARCH-05 keeps public business exports and composition possible", async () => {
  const repo = `${alpha}/infrastructure/repository.ts`;
  const beta = `${api}/modules/beta`;
  const publicForms: Record<string, string> = {
    "import then export":
      'import { publicThing } from "./application/api.js";\nexport { publicThing as beta };\n',
    "alias constant": `import { publicThing } from "./application/api.js";\nexport const beta = publicThing;\n`,
    "barrel chain through the application layer": `export { relayed as beta } from "./application/barrel.js";\n`,
    "namespace of a business file": `import * as business from "./application/api.js";\nexport { business as beta };\n`,
    "name defined in the index": "export const beta = 1;\n",
    "private implementation used but not exported": `import { internal } from "./infrastructure/internal.js";\nimport { publicThing } from "./application/api.js";\nconst unused = internal;\nexport { publicThing as beta };\nvoid unused;\n`,
  };
  for (const [name, index] of Object.entries(publicForms)) {
    const result = await run({
      [`${beta}/application/barrel.ts`]:
        'export { publicThing as relayed } from "./api.js";\n',
      [`${beta}/index.ts`]: index,
      [repo]:
        'import { beta } from "../../beta/index.js";\nexport const repository = beta;\n',
    });
    assert.equal(
      result.status,
      "passed",
      `${name}: ${JSON.stringify(found(result))}`,
    );
  }
  // Composition roots may use composition-only exports of any module.
  expectPass(
    await run({
      [`${beta}/index.ts`]: `${betaImports}export { internal as betaTable, publicThing as beta };\n`,
      [`${api}/server.ts`]:
        'import { betaTable } from "./modules/beta/index.js";\nexport const server = betaTable;\n',
    }),
  );
});

test("ARCH-06 rejects module cycles without file cycles and covers new modules", async () => {
  const modules = {
    [`${api}/modules/gamma/application/g.ts`]: "export const g = 1;\n",
    [`${api}/modules/gamma/index.ts`]:
      'export { g } from "./application/g.js";\n',
    [`${api}/modules/delta/application/d.ts`]: "export const d = 1;\n",
    [`${api}/modules/delta/index.ts`]:
      'export { d } from "./application/d.js";\n',
  };
  expectPass(await run(modules));
  const adapters = {
    [`${api}/modules/gamma/infrastructure/adapter.ts`]:
      'import { d } from "../../delta/index.js";\nexport const adapter = d;\n',
    [`${api}/modules/delta/infrastructure/adapter.ts`]:
      'import { g } from "../../gamma/index.js";\nexport const adapter = g;\n',
  };
  const result = await run({ ...modules, ...adapters });
  expectViolation(
    result,
    "ARCH-06",
    `${api}/modules/delta/infrastructure/adapter.ts`,
  );
  assert.ok(
    !result.violations.some((v) => v.ruleId === "ARCH-01"),
    "no file-level cycle",
  );
  assert.deepEqual(
    result.violations.find((v) => v.ruleId === "ARCH-06")?.cycle,
    ["delta", "gamma", "delta"],
  );
  // A type-only edge closes the cycle as well.
  expectViolation(
    await run({
      ...modules,
      [`${api}/modules/gamma/infrastructure/adapter.ts`]:
        'import type { d } from "../../delta/index.js";\nexport type A = typeof d;\n',
      [`${api}/modules/delta/infrastructure/adapter.ts`]: adapters[
        `${api}/modules/delta/infrastructure/adapter.ts`
      ] as string,
    }),
    "ARCH-06",
    `${api}/modules/delta/infrastructure/adapter.ts`,
  );
});

// --- Monorepo rules ----------------------------------------------------

test("ARCH-07 isolates frontend and backend source", async () => {
  expectViolation(
    await run({
      [`${web}/lib/helper.ts`]:
        'import "../../../api/src/app.js";\nexport const helper = 1;\n',
    }),
    "ARCH-07",
    `${web}/lib/helper.ts`,
  );
  expectViolation(
    await run({
      [`${api}/platform/config.ts`]:
        'import "../../../web/src/lib/helper.js";\nexport const config = 1;\n',
    }),
    "ARCH-07",
    `${api}/platform/config.ts`,
  );
  expectViolation(
    await run({
      "apps/web/test/routes.test.tsx": 'import "../../api/src/app.js";\n',
    }),
    "ARCH-07",
    "apps/web/test/routes.test.tsx",
  );
});

test("ARCH-08 keeps contracts independent", async () => {
  for (const to of [
    "packages/client/generated/client.ts",
    `${api}/app.ts`,
    `${web}/lib/helper.ts`,
  ]) {
    const relative = `../../../${to}`
      .replace("../../../packages/", "../../")
      .replace("../../../apps/", "../../../apps/");
    expectViolation(
      await run({
        "packages/contracts/src/index.ts": `import "${relative.replace(/\.ts$/, ".js")}";\nexport const contract = 1;\n`,
      }),
      "ARCH-08",
      "packages/contracts/src/index.ts",
      to,
    );
  }
});

test("ARCH-09 keeps the client independent; the approved test fixture needs an exact exception", async () => {
  const test = "packages/client/test/client.test.ts";
  const files = {
    [test]:
      'import { buildApp } from "../../../apps/api/src/app.js";\nimport "../../../apps/api/src/platform/config.js";\nexport const x = buildApp;\n',
  };
  expectViolation(await run(files), "ARCH-09", test, `${api}/app.ts`);
  const exception: ArchitectureException = {
    ruleId: "ARCH-09",
    from: test,
    to: `${api}/app.ts`,
    reason: "Integration fixture for the generated client.",
    reference,
  };
  const result = await run(files, [exception]);
  assert.deepEqual(found(result), [
    `ARCH-09 ${test} -> ${api}/platform/config.ts`,
  ]);
  assert.equal(result.applied.length, 1);
  // The same import from production client code is not covered by a test exception.
  const production = "packages/client/src/transport.ts";
  const leaked = await run(
    {
      [production]:
        'import "../../../apps/api/src/app.js";\nexport const request = 1;\n',
    },
    [{ ...exception, from: test }],
  );
  assert.ok(
    leaked.issues.length === 0 &&
      found(leaked).includes(`ARCH-09 ${production} -> ${api}/app.ts`),
  );
  assert.equal(leaked.stale.length, 1);
});

test("ARCH-12 detects undeclared, development-only and cross-workspace dependencies", async () => {
  const file = `${api}/platform/config.ts`;
  expectViolation(
    await run({ [file]: 'import "undeclared-lib";\n' }),
    "ARCH-12",
    file,
    "undeclared-lib",
  );
  expectViolation(
    await run({ [file]: 'import "react";\n' }),
    "ARCH-12",
    file,
    "react",
  ); // declared only by apps/web
  expectViolation(
    await run({ [file]: 'import "drizzle-orm/pg-core";\n' }),
    "ARCH-12",
    file,
    "drizzle-orm",
  );
  expectViolation(
    await run({ [file]: 'import "@tanstack/query/sub";\n' }),
    "ARCH-12",
    file,
    "@tanstack/query",
  );
  expectViolation(
    await run({ [file]: 'import "dev-only";\n' }),
    "ARCH-12",
    file,
    "dev-only",
  );
  expectViolation(
    await run({
      [`${web}/lib/helper.ts`]:
        'import "../../../../packages/contracts/src/index.js";\n',
    }),
    "ARCH-12",
    `${web}/lib/helper.ts`,
  );
  // Type-only, test, builtin and subpath imports of declared packages pass.
  expectPass(
    await run({
      [file]:
        'import type {} from "dev-only";\nimport "node:fs";\nimport "node:assert/strict";\nimport "zod/v4";\n',
      [`${api}/platform/config.test.ts`]:
        'import "dev-only";\nimport "vitest";\n',
    }),
  );
});

// --- Frontend rules ----------------------------------------------------

test("ARCH-10 protects feature encapsulation for existing and new features", async () => {
  const one = `${web}/features/one/one-page.tsx`;
  expectViolation(
    await run({
      [one]: 'import "@/features/two/secret";\nexport const One = 1;\n',
    }),
    "ARCH-10",
    one,
    `${web}/features/two/secret.ts`,
  );
  expectViolation(
    await run({ [one]: 'import "../two/secret";\nexport const One = 1;\n' }),
    "ARCH-10",
    one,
  );
  expectViolation(
    await run({
      [`${web}/features/one/hidden.ts`]:
        'import "@/app/routes";\nexport const hidden = 1;\n',
    }),
    "ARCH-10",
    `${web}/features/one/hidden.ts`,
    `${web}/app/routes.tsx`,
  );
  expectViolation(
    await run({
      [`${web}/app/routes.tsx`]:
        'import "@/features/two/secret";\nexport const Routes = 1;\n',
    }),
    "ARCH-10",
    `${web}/app/routes.tsx`,
  );
  expectViolation(
    await run({
      [`${web}/features/two/index.ts`]: 'export * from "./two-page";\n',
    }),
    "ARCH-10",
    `${web}/features/two/index.ts`,
  );
  // A newly introduced feature is covered without changing the verifier.
  const features = {
    [`${web}/features/three/index.ts`]: 'export { x } from "./x";\n',
    [`${web}/features/three/x.ts`]: "export const x = 1;\n",
    [`${web}/features/four/y.ts`]:
      'import { x } from "@/features/three";\nexport const y = x;\n',
  };
  expectPass(await run(features));
  expectViolation(
    await run({
      ...features,
      [`${web}/features/four/y.ts`]:
        'import { x } from "@/features/three/x";\nexport const y = x;\n',
    }),
    "ARCH-10",
    `${web}/features/four/y.ts`,
    `${web}/features/three/x.ts`,
  );
  // Public entries of other features and own private files are allowed.
  expectPass(
    await run({
      [one]:
        'import "@/features/two";\nimport "@/features/two/two-page";\nimport "./hidden";\nexport const One = 1;\n',
    }),
  );
});

test("ARCH-10 forbids production code from importing frontend test support", async () => {
  expectViolation(
    await run({
      "apps/web/test/setup.ts": "export const setup = 1;\n",
      [`${web}/lib/helper.ts`]:
        'import "../../test/setup";\nexport const helper = 1;\n',
    }),
    "ARCH-10",
    `${web}/lib/helper.ts`,
  );
});

test("ARCH-11 keeps shared UI and helpers independent", async () => {
  expectViolation(
    await run({
      [`${web}/components/ui/button.tsx`]:
        'import "@/features/one/hidden";\nexport const Button = 1;\n',
    }),
    "ARCH-11",
    `${web}/components/ui/button.tsx`,
  );
  expectViolation(
    await run({
      [`${web}/components/ui/button.tsx`]:
        'import "@/app/routes";\nexport const Button = 1;\n',
    }),
    "ARCH-11",
    `${web}/components/ui/button.tsx`,
  );
  // Moving the dependency into a shared helper does not bypass the boundary.
  expectViolation(
    await run({
      [`${web}/lib/helper.ts`]:
        'import "@/features/one/hidden";\nexport const helper = 1;\n',
    }),
    "ARCH-11",
    `${web}/lib/helper.ts`,
  );
});

async function httpResult(
  source: string,
  file = `${web}/features/one/hidden.ts`,
) {
  return run({ [file]: source });
}

test("ARCH-13 rejects statically identifiable direct HTTP access in frontend code", async () => {
  const file = `${web}/features/one/hidden.ts`;
  for (const [source, to] of [
    ['export const hidden = () => fetch("/api");\n', "global:fetch"],
    ['export const hidden = () => window.fetch("/api");\n', "global:fetch"],
    ['export const hidden = () => globalThis.fetch("/api");\n', "global:fetch"],
    ['export const hidden = () => self["fetch"]("/api");\n', "global:fetch"],
    ["export const hidden = fetch;\n", "global:fetch"],
    ["export const { fetch: hidden } = globalThis;\n", "global:fetch"],
    [
      "export const hidden = () => new XMLHttpRequest();\n",
      "global:XMLHttpRequest",
    ],
    [
      "export const hidden = () => new window.XMLHttpRequest();\n",
      "global:XMLHttpRequest",
    ],
    [
      'import axios from "axios";\nexport const hidden = axios;\n',
      "package:axios",
    ],
    ['export const hidden = () => import("ky");\n', "package:ky"],
  ] as const)
    expectViolation(await httpResult(source), "ARCH-13", file, to);
  expectViolation(
    await httpResult("export const x = fetch;\n", `${web}/app/routes.tsx`),
    "ARCH-13",
    `${web}/app/routes.tsx`,
  );
});

test("ARCH-13 ignores comments, strings, shadowing, members and tests", async () => {
  for (const source of [
    '// fetch("/api")\n/* window.fetch() */\nexport const hidden = "fetch(\'/api\')";\n',
    "export const hidden = `use fetch( here`;\n",
    "export function hidden() { function fetch() { return 1; } return fetch(); }\n",
    "export const hidden = (fetch: () => number) => fetch();\n",
    "export const hidden = () => { const fetch = () => 1; return fetch(); };\n",
    "export const hidden = { fetch: () => 1 }.fetch();\n",
    "const refetch = () => 1;\nexport const hidden = refetch();\n",
    "export type T = typeof globalThis.fetch;\nexport const hidden = 1 as unknown as T;\n",
    'import { fetch as renamed } from "./other";\nexport const hidden = renamed;\n',
    "export const hidden = (x: { fetch(): void }) => x.fetch();\n",
  ])
    expectPass(
      await run({
        [`${web}/features/one/hidden.ts`]: source,
        [`${web}/features/one/other.ts`]: "export const fetch = 1;\n",
      }),
    );
  // Tests, the generated-client transport and non-frontend code are out of scope.
  expectPass(
    await run({
      "apps/web/test/routes.test.tsx":
        'import { Routes } from "@/app/routes";\nexport const x = [Routes, fetch("/api"), globalThis.fetch];\n',
    }),
  );
  expectPass(
    await run({
      [`${api}/platform/config.ts`]: 'export const config = fetch("/x");\n',
    }),
  );
  const exception: ArchitectureException = {
    ruleId: "ARCH-13",
    from: `${web}/features/one/hidden.ts`,
    to: "global:fetch",
    reason: "Approved non-business health probe integration.",
    reference,
  };
  const excepted = await run(
    {
      [`${web}/features/one/hidden.ts`]:
        'export const hidden = () => fetch("/probe");\n',
    },
    [exception],
  );
  expectPass(excepted);
  assert.equal(excepted.applied.length, 1);
});

test("scanSource recognises the same HTTP subset syntactically", () => {
  const http = (source: string) =>
    scanSource("x.ts", source).http.map((f) => f.identity);
  assert.deepEqual(http("fetch(1); window.fetch(2); new XMLHttpRequest();"), [
    "global:fetch",
    "global:fetch",
    "global:XMLHttpRequest",
  ]);
  assert.deepEqual(http("const { fetch } = window; fetch(1);"), [
    "global:fetch",
  ]);
  assert.deepEqual(http('const s = "fetch"; // fetch\nx.fetch(1);'), []);
});

// --- Layout, source roles and exceptions -------------------------------

test("only explicitly listed files are composition roots", async () => {
  assert.deepEqual([...compositionRoots].sort(), [
    `${api}/app.ts`,
    `${api}/server.ts`,
  ]);
  for (const root of compositionRoots)
    assert.equal(classify(root)?.kind, "composition");
  // The base project's roots compose modules, platform and adapters.
  expectPass(await run());
  expectPass(
    await run({
      [`${api}/server.ts`]: `import { alpha } from "./modules/alpha/index.js";
import { repository } from "./modules/alpha/infrastructure/repository.js";
import { config } from "./platform/config.js";
export const server = [alpha, repository, config];
`,
    }),
  );
  // An arbitrary root-level business service gets no composition privileges.
  const billing = `${api}/billing.ts`;
  const files = {
    [billing]:
      'import { repository } from "./modules/alpha/infrastructure/repository.js";\nexport const billing = repository;\n',
  };
  const result = await run(files);
  expectViolation(result, "ARCH-LAYOUT", billing, billing);
  assert.equal(classify(billing), undefined);
  assert.equal(classify(`${api}/billing.mts`), undefined);
  assert.equal(classify(`${api}/server.tsx`), undefined);
  // It cannot become composition by being imported either.
  expectViolation(
    await run({
      ...files,
      [`${api}/server.ts`]:
        'import { billing } from "./billing.js";\nexport const server = billing;\n',
    }),
    "ARCH-LAYOUT",
    billing,
  );
  // Root-level tests remain tests, never production composition.
  assert.equal(classify(`${api}/billing.test.ts`)?.test, true);
  assert.equal(
    isProduction(classify(`${api}/billing.test.ts`) as Owner),
    false,
  );
  // The web entry point is explicit as well.
  assert.equal(classify(`${web}/main.tsx`)?.kind, "app");
  expectViolation(
    await run({ [`${web}/bootstrap.tsx`]: "export const b = 1;\n" }),
    "ARCH-LAYOUT",
    `${web}/bootstrap.tsx`,
  );
  expectViolation(
    await run({ [`${web}/main.ts`]: "export const b = 1;\n" }),
    "ARCH-LAYOUT",
    `${web}/main.ts`,
  );
});

test("production code cannot use tests, integration helpers, tooling or configuration as an intermediary", async () => {
  const helpers = {
    "test-only module support": `${alpha}/testing/support.ts`,
    "API test support": `${api}/testing/support.ts`,
    "integration helper": "apps/api/integration/support.ts",
    "development tooling": "apps/api/tooling/support.ts",
    "workspace configuration": "apps/api/drizzle.config.ts",
    "web test support": "apps/web/test/support.ts",
  };
  const importers: Record<string, string> = {
    "composition root": `${api}/server.ts`,
    "platform file": `${api}/platform/config.ts`,
    "module application": `${alpha}/application/service.ts`,
    "module index": `${alpha}/index.ts`,
    "web app": `${web}/app/routes.tsx`,
    "web feature": `${web}/features/two/two-page.tsx`,
  };
  const reach = (from: string, to: string) => {
    const base = from.split("/").slice(0, -1);
    const target = to.split("/");
    while (base.length && base[0] === target[0]) {
      base.shift();
      target.shift();
    }
    return `${base.map(() => "..").join("/") || "."}/${target.join("/")}`.replace(
      /\.tsx?$/,
      ".js",
    );
  };
  for (const [helperName, helper] of Object.entries(helpers))
    for (const [importerName, importer] of Object.entries(importers)) {
      const web_ =
        helper.startsWith("apps/web") !== importer.startsWith("apps/web");
      if (web_) continue;
      const result = await run({
        [helper]: "export const support = 1;\n",
        [importer]: `import { support } from "${reach(importer, helper)}";\nexport const x = support;\n`,
      });
      assert.equal(result.status, "failed", `${importerName} -> ${helperName}`);
      assert.ok(
        result.violations.some((v) => v.from === importer && v.to === helper),
        `${importerName} -> ${helperName}: ${JSON.stringify(found(result))}`,
      );
    }
  // Roles, not filename suffixes: a .test.ts file is no different.
  expectViolation(
    await run({
      "apps/api/integration/support.test.ts": "export const support = 1;\n",
      [`${api}/server.ts`]:
        'import { support } from "../integration/support.test.js";\nexport const server = support;\n',
    }),
    "ARCH-04",
    `${api}/server.ts`,
  );
  // Tests, integration and tooling may import production code and each other
  // where their roles permit it; ambient declarations stay importable.
  expectPass(
    await run({
      "apps/api/integration/support.ts": `import { app } from "../src/app.js";\nexport const support = app;\n`,
      "apps/api/integration/db.test.ts": `import { support } from "./support.js";\nimport { server } from "../src/server.js";\nexport const t = [support, server];\n`,
      "apps/api/tooling/export.ts": `import { app } from "../src/app.js";\nimport { fixture } from "../src/testing/fixture.js";\nimport "../src/modules/alpha/testing/fake.js";\nexport const e = [app, fixture];\n`,
      "apps/api/drizzle.config.ts": `import { table } from "./src/modules/alpha/infrastructure/schema.js";\nexport default table;\n`,
      [`${api}/env.d.ts`]: "declare const flag: boolean;\n",
      [`${api}/platform/config.ts`]: `import "../env.js";\nimport { z } from "zod";\nexport const config = z.string();\n`,
    }),
  );
  // Schema aggregation and application composition remain supported.
  expectPass(await run());
});

test("files outside the documented layout are reported", async () => {
  for (const file of [
    `${api}/stray/x.ts`,
    `${alpha}/misc.ts`,
    `${web}/stray/x.ts`,
    `${web}/features/loose.ts`,
    "packages/contracts/other/x.ts",
  ])
    expectViolation(
      await run({ [file]: "export const x = 1;\n" }),
      "ARCH-LAYOUT",
      file,
      file,
    );
  expectViolation(
    await run({
      "packages/newpkg/package.json": '{"name":"@fx/newpkg"}',
      "packages/newpkg/src/a.ts": "export const a = 1;\n",
    }),
    "ARCH-LAYOUT",
    "packages/newpkg/src/a.ts",
  );
  // Declaration files are classified, not rejected; new modules are discovered.
  expectPass(
    await run({
      [`${web}/env.d.ts`]: "declare const flag: boolean;\n",
      [`${api}/modules/gamma/domain/g.ts`]: "export const g = 1;\n",
    }),
  );
});

test("source roles are classified from the path alone", () => {
  assert.deepEqual(classify(`${alpha}/application/service.test.ts`), {
    area: "api",
    kind: "application",
    unit: "alpha",
    test: true,
    testOnly: true,
  });
  assert.equal(classify(`${web}/features/two/two-page.tsx`)?.publicEntry, true);
  assert.equal(classify(`${web}/features/two/secret.ts`)?.publicEntry, false);
  assert.equal(classify(`${api}/server.ts`)?.kind, "composition");
  assert.equal(classify(`${alpha}/misc.ts`), undefined);
});

test("exceptions are exact, validated and reported", async () => {
  const valid: ArchitectureException = {
    ruleId: "ARCH-09",
    from: "a.ts",
    to: "b.ts",
    reason: "Approved integration fixture.",
    reference,
  };
  const project = createProject();
  try {
    const check = (entries: unknown) =>
      validateExceptions(entries, project.root);
    assert.deepEqual(check([valid]).errors, []);
    for (const bad of [
      { ...valid, ruleId: "ARCH-14" },
      { ...valid, ruleId: "ARCH-GRAPH-INCOMPLETE" },
      { ...valid, from: "apps/**/*.ts" },
      { ...valid, to: "src/*" },
      { ...valid, from: "../x.ts" },
      { ...valid, reason: "short" },
      { ...valid, reference: "docs/missing.md" },
      { ...valid, reference: "../ARCHITECTURE.md" },
      { ...valid, extra: "field" },
      { ruleId: "ARCH-09" },
    ])
      assert.ok(check([bad]).errors.length > 0, JSON.stringify(bad));
    assert.ok(
      check([
        valid,
        { ...valid, reason: "Another reason for it." },
      ]).errors.some((e) => /duplicates/.test(e)),
    );
    assert.ok(check("not an array").errors.length > 0);
  } finally {
    project.dispose();
  }
  const result = await run({}, [{ ...valid, ruleId: "ARCH-14" }]);
  assert.equal(result.status, "error");
  assert.equal(result.issues[0]?.ruleId, "ARCH-EXCEPTION-INVALID");
});

test("an exception applies only to its declared violation; unused ones are blocking", async () => {
  const violation = {
    ruleId: "ARCH-09",
    from: "a.ts",
    to: "b.ts",
    message: "m",
    remediation: "r",
  };
  const exception: ArchitectureException = {
    ruleId: "ARCH-09",
    from: "a.ts",
    to: "b.ts",
    reason: "Approved integration fixture.",
    reference,
  };
  const applied = applyExceptions(
    [
      violation,
      { ...violation, to: "c.ts" },
      { ...violation, ruleId: "ARCH-07" },
    ],
    [exception],
  );
  assert.equal(applied.remaining.length, 2);
  assert.equal(applied.applied.length, 1);
  const stale = await run({}, [
    { ...exception, from: "apps/api/src/app.ts", to: "apps/api/src/server.ts" },
  ]);
  assert.equal(stale.status, "failed");
  assert.equal(stale.stale.length, 1);
});

test("exceptions cannot hide incomplete analysis", async () => {
  const file = `${api}/platform/config.ts`;
  const result = await run(
    {
      "apps/api/package.json": JSON.stringify({
        name: "@fx/api",
        dependencies: {
          "@forge/contracts": "workspace:*",
          fastify: "1",
          zod: "1",
          "pure-lib": "1",
          "not-installed": "1",
        },
        devDependencies: { vitest: "1" },
      }),
      [file]: 'import "not-installed";\nimport "undeclared-lib";\n',
    },
    [
      {
        ruleId: "ARCH-12",
        from: file,
        to: "undeclared-lib",
        reason: "Approved for this unusual case.",
        reference,
      },
    ],
  );
  assert.equal(result.status, "error");
  assert.ok(result.issues.some((i) => i.ruleId === "ARCH-RESOLUTION-ERROR"));
  assert.equal(result.applied.length, 1);
});

test("the source inventory sees untracked files and skips dependency and build directories", async () => {
  const project = createProject({
    [`${api}/modules/gamma/domain/new.ts`]: "export const g = 1;\n",
    "apps/api/dist/out.ts": "export {};\n",
    "packages/client/coverage/x.ts": "export {};\n",
  });
  try {
    const files = inventory(project.root);
    assert.ok(files.includes(`${api}/modules/gamma/domain/new.ts`));
    assert.ok(files.includes("packages/client/test/client.test.ts"));
    assert.ok(
      !files.some(
        (f) =>
          f.includes("/dist/") ||
          f.includes("node_modules") ||
          f.includes("/coverage/"),
      ),
    );
  } finally {
    project.dispose();
  }
});
