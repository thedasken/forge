import assert from "node:assert/strict";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createChecks } from "./checks.ts";
import { type Check, resolveChecks } from "./config.ts";
import { artifactRoots, classifyContracts } from "./contract-result.ts";
import { execute } from "./process.ts";

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const worker = fileURLToPath(new URL("contract-worker.ts", import.meta.url));
const production = artifactRoots[0];
const fixtureClient = `${artifactRoots[1]}/client.ts`;

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "forge-contract-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      scripts: { "contracts:generate": "node generate.mjs" },
    }),
    "pnpm-workspace.yaml": "pmOnFail: ignore\nverifyDepsBeforeRun: false\n",
    "modules/new-feature.mjs": 'export const route = "/new-feature";\n',
    "packages/schemas/index.mjs":
      'export { route } from "../../modules/new-feature.mjs";\n',
    "generate.mjs": `
      import { mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
      import { basename, dirname } from "node:path";
      if (process.env.DATABASE_URL || existsSync(".env.local")) throw new Error("Ambient configuration");
      if (!existsSync("modules/empty")) throw new Error("Missing empty input directory");
      const mode = await import("./mode.mjs").then(({ default: value }) => value);
      if (mode === "snapshot-only") {
        writeFileSync("modules/new-feature.mjs", 'export const route = "/snapshot-only";');
      }
      const dependency = "node_modules/private-data/state";
      if ((statSync("node_modules/private-data").mode & 0o777) !== 0o700) {
        throw new Error("Changed dependency directory mode");
      }
      if (readFileSync(dependency, "utf8") !== "original") throw new Error("Shared dependency");
      writeFileSync(dependency, "generation-local");
      if (${JSON.stringify(artifactRoots)}.some(existsSync)) throw new Error("Existing artifact root");
      const { route } = await import("schemas/index.mjs");
      if (mode === "remote") {
        try {
          await fetch("http://127.0.0.1:65534/spec.json");
        } catch (error) {
          if (error.cause?.code === "ERR_ACCESS_DENIED") throw error;
        }
      }
      if (mode === "fail") {
        console.error("GENERATED_SECRET_SENTINEL");
        process.exit(1);
      }
      if (mode === "wait") {
        writeFileSync("../ready", String(process.pid));
        await new Promise(resolve => setTimeout(resolve, 30000));
      }
      if (mode === "missing") process.exit(0);
      for (const dir of ${JSON.stringify(artifactRoots)}) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(dir + "/openapi.json", route);
        writeFileSync(dir + "/client.ts", mode === "random" ? basename(process.cwd()) : route);
      }
      if (mode === "escape") {
        const { symlinkSync } = await import("node:fs");
        symlinkSync("/etc/passwd", "${production}/escape");
      }
    `,
    "mode.mjs": 'export default "normal";\n',
    ".env.local": "DATABASE_URL=DATABASE_SECRET_SENTINEL",
  };
  await mkdir(join(root, "node_modules/private-data"), { recursive: true });
  await chmod(join(root, "node_modules/private-data"), 0o700);
  await writeFile(join(root, "node_modules/private-data/state"), "original");
  await mkdir(join(root, "modules/empty"), { recursive: true });
  await mkdir(join(root, "packages/schemas"), { recursive: true });
  await symlink("../packages/schemas", join(root, "node_modules/schemas"));
  for (const [file, content] of Object.entries(files))
    await writeFile(join(root, file), content);
  for (const path of artifactRoots) {
    await mkdir(join(root, path), { recursive: true });
    for (const file of ["openapi.json", "client.ts"])
      await writeFile(join(root, path, file), "/new-feature");
  }
  const check = {
    id: "contracts",
    profile: "standard",
    required: true,
    privateScratch: true,
    timeoutMs: 12_000,
    classify: classifyContracts,
    command: [
      "sh",
      "-c",
      'cd "$1" && shift && exec "$@"',
      "fixture",
      root,
      process.execPath,
      worker,
    ],
  } as const satisfies Check;
  return {
    root,
    check,
    mode: (mode: string) =>
      writeFile(join(root, "mode.mjs"), `export default "${mode}";`),
    run: () => execute(check, new AbortController().signal),
  };
}

test("complete artifact inventory and snapshot workspace imports determine drift", async (t) => {
  const p = await project(t);
  assert.equal((await p.run()).status, "passed");
  assert.equal(
    await readFile(join(p.root, "node_modules/private-data/state"), "utf8"),
    "original",
  );
  // Only the private copy changes before the workspace import is resolved.
  // An import through an original checkout link would still return /new-feature.
  await p.mode("snapshot-only");
  const isolated = await p.run();
  assert.equal(isolated.status, "failed");
  assert.equal(isolated.diagnostics.length, 4);
  assert(
    isolated.diagnostics.every(({ ruleId }) => ruleId === "CONTRACT-DRIFT"),
  );
  assert.equal(
    await readFile(join(p.root, "modules/new-feature.mjs"), "utf8"),
    'export const route = "/new-feature";\n',
  );
  await p.mode("normal");

  // Move the untracked module and change the import and HTTP contract together.
  await rename(
    join(p.root, "modules/new-feature.mjs"),
    join(p.root, "modules/renamed.mjs"),
  );
  await writeFile(
    join(p.root, "modules/renamed.mjs"),
    'export const route = "/renamed";\n',
  );
  await writeFile(
    join(p.root, "packages/schemas/index.mjs"),
    'export { route } from "../../modules/renamed.mjs";',
  );
  const drift = await p.run();
  assert.equal(drift.status, "failed");
  assert.deepEqual(
    drift.diagnostics.map(({ ruleId }) => ruleId),
    Array(4).fill("CONTRACT-DRIFT"),
  );
  assert.equal(
    await readFile(join(p.root, production, "openapi.json"), "utf8"),
    "/new-feature",
  );

  for (const path of artifactRoots)
    for (const file of ["openapi.json", "client.ts"])
      await writeFile(join(p.root, path, file), "/renamed");
  assert.equal((await p.run()).status, "passed");
  await writeFile(join(p.root, fixtureClient), "manually changed");
  await rm(join(p.root, production, "openapi.json"));
  await writeFile(join(p.root, production, "removed-endpoint.ts"), "obsolete");
  const violations = await p.run();
  assert.deepEqual(
    violations.diagnostics.map(({ ruleId, file }) => [ruleId, file]),
    [
      ["CONTRACT-MISSING", `${production}/openapi.json`],
      ["CONTRACT-DRIFT", fixtureClient],
      ["CONTRACT-EXTRA", `${production}/removed-endpoint.ts`],
    ],
  );
});

test("non-determinism, missing generation, symlinks and private process failures", async (t) => {
  const p = await project(t);
  for (const [mode, status, rule] of [
    ["random", "failed", "CONTRACT-NONDETERMINISTIC"],
    ["missing", "error", "CONTRACT-GENERATION-ERROR"],
    ["escape", "error", "CONTRACT-GENERATION-ERROR"],
    ["fail", "error", "CONTRACT-GENERATION-ERROR"],
    ["remote", "error", "CONTRACT-GENERATION-ERROR"],
  ] as const) {
    await p.mode(mode);
    const result = await p.run();
    assert.equal(result.status, status);
    assert(result.diagnostics.every(({ ruleId }) => ruleId === rule));
    assert(!JSON.stringify(result).includes("SECRET_SENTINEL"));
    assert.equal(result.output, undefined);
  }
  await p.mode("normal");
  const dependencyLink = join(p.root, "node_modules/escape");
  await symlink(p.root, dependencyLink);
  const escapingDependency = await p.run();
  assert.equal(escapingDependency.status, "error");
  assert.equal(
    escapingDependency.diagnostics[0]?.ruleId,
    "CONTRACT-GENERATION-ERROR",
  );
  await rm(dependencyLink);
  await rm(join(p.root, production), { recursive: true });
  await symlink(join(p.root, "modules"), join(p.root, production));
  assert.equal(
    (await p.run()).diagnostics[0]?.ruleId,
    "CONTRACT-SNAPSHOT-ERROR",
  );
  await rm(join(p.root, production));
  await mkdir(join(p.root, ".forge"));
  await rename(
    join(p.root, "node_modules"),
    join(p.root, ".forge", "missing-deps"),
  );
  const broken = await p.run();
  assert.equal(broken.status, "error");
  assert.equal(broken.diagnostics[0]?.ruleId, "CONTRACT-GENERATION-ERROR");
});

test("worker protocol fails closed and never relays raw output", () => {
  const drift = { ruleId: "CONTRACT-MISSING", file: fixtureClient };
  const stdout = (issues: unknown[]) =>
    JSON.stringify({ schemaVersion: 1, issues });
  const clean = {
    exitCode: 0,
    stdout: stdout([]),
    stderr: "",
    truncated: false,
  };
  assert.equal(classifyContracts(clean).status, "passed");
  assert.equal(
    classifyContracts({ ...clean, exitCode: 1, stdout: stdout([drift]) })
      .status,
    "failed",
  );
  for (const extra of [
    { exitCode: 1 },
    { stdout: stdout([drift]) },
    {
      exitCode: 1,
      stdout: stdout([{ ...drift, file: `${production}/../private` }]),
    },
    { stdout: "{SECRET_SENTINEL" },
    { truncated: true },
    { stderr: "SECRET_SENTINEL" },
  ]) {
    const verdict = classifyContracts({ ...clean, ...extra });
    assert.equal(verdict.status, "error");
    assert(!JSON.stringify(verdict).includes("SECRET_SENTINEL"));
  }
});

test("targeted contracts only select local prerequisites and profiles include contracts once", () => {
  const checks = createChecks();
  const ids = (profile: "fast" | "standard" | "full") =>
    resolveChecks(checks, profile, [], 2).map(({ id }) => id);
  assert(!ids("fast").includes("contracts"));
  for (const profile of ["standard", "full"] as const)
    assert.equal(ids(profile).filter((id) => id === "contracts").length, 1);
  assert.deepEqual(
    resolveChecks(checks, "full", ["contracts"], 2).map(({ id }) => id),
    [
      "env-node",
      "env-pnpm",
      "env-workspaces",
      "env-lockfile",
      "env-dependencies",
      "contracts",
    ],
  );
});

test("runner owns separate scratch directories and removes them after timeout and cancellation", async (t) => {
  const controller = new AbortController();
  const projects = await Promise.all([project(t), project(t)]);
  const markers = await Promise.all(
    projects.map(async ({ root }) => {
      const marker = join(root, ".forge/started");
      await mkdir(dirname(marker));
      const generator = join(root, "generate.mjs");
      const code = await readFile(generator, "utf8");
      await writeFile(
        generator,
        code.replace(
          'writeFileSync("../ready", String(process.pid))',
          `writeFileSync(${JSON.stringify(marker)}, process.cwd())`,
        ),
      );
      return marker;
    }),
  );
  await Promise.all(projects.map((p) => p.mode("wait")));
  const jobs = projects.map(({ check }, index) =>
    execute(
      {
        ...check,
        timeoutMs: index === 0 ? 2_500 : 10_000,
      },
      index === 0 ? new AbortController().signal : controller.signal,
    ),
  );
  for (let attempt = 0; attempt < 200; attempt++) {
    if ((await Promise.all(markers.map(exists))).every(Boolean)) break;
    await delay(10);
  }
  const paths = await Promise.all(
    markers.map(async (marker) => dirname(await readFile(marker, "utf8"))),
  );
  assert.notEqual(paths[0], paths[1]);
  controller.abort();
  const results = await Promise.all(jobs);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["timeout", "cancelled"],
  );
  for (const path of paths)
    await assert.rejects(access(path), { code: "ENOENT" });
});

test("a source edit during generation invalidates the verdict", async (t) => {
  const p = await project(t);
  const marker = join(p.root, ".forge/started");
  await mkdir(join(p.root, ".forge"));
  // The marker is outside the inventory and the child signals after capture.
  const generator = join(p.root, "generate.mjs");
  const code = await readFile(generator, "utf8");
  await writeFile(
    generator,
    code.replace(
      "const mode =",
      `
    writeFileSync(${JSON.stringify(marker)}, "started");
    await new Promise(resolve => setTimeout(resolve, 300));
    const mode =`,
    ),
  );
  const run = p.run();
  for (let attempt = 0; attempt < 400; attempt++) {
    if (
      await access(marker).then(
        () => true,
        () => false,
      )
    )
      break;
    await delay(10);
  }
  await access(marker);
  const source = join(p.root, "modules/new-feature.mjs");
  await writeFile(source, 'export const route = "/changed";');
  const result = await run;
  assert.equal(result.status, "error");
  assert.equal(result.diagnostics[0]?.ruleId, "CONTRACT-SOURCE-CHANGED");
});
