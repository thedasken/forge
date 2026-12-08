import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CheckResult } from "./results.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const pnpmVersion = "12.99.0";
const image = `postgres:17@sha256:${"a".repeat(64)}`;
const secret = "postgres://user:DO-NOT-REPORT@host/db";

function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "forge-environment-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const bin = join(cwd, "bin");
  function write(path: string, value: string, mode = 0o600) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value, { mode });
  }
  function program(path: string, script: string) {
    write(path, `#!/bin/sh\n${script}\n`, 0o700);
  }
  function pins(node = process.versions.node, nvm = node) {
    write(
      "package.json",
      JSON.stringify({
        engines: { node },
        packageManager: `pnpm@${pnpmVersion}`,
        devDependencies: { "@biomejs/biome": "2.0.0" },
      }),
    );
    write(".nvmrc", nvm);
    write(
      "Dockerfile",
      `FROM node:${node}-bookworm-slim@sha256:${"b".repeat(64)} AS node-runtime\nRUN npm install --global --ignore-scripts pnpm@${pnpmVersion}\n`,
    );
  }
  const projects: {
    path: string;
    name?: string;
    dependencies?: Record<string, { version: string }>;
    devDependencies?: Record<string, { version: string }>;
  }[] = [
    { path: cwd, devDependencies: { "@biomejs/biome": { version: "2.0.0" } } },
    { name: "@forge/example", path: join(cwd, "packages/example") },
    {
      name: "@forge/api",
      path: join(cwd, "apps/api"),
      dependencies: {
        "@forge/example": { version: "link:../../packages/example" },
      },
    },
  ];
  function pnpm(
    observed = pnpmVersion,
    lock = JSON.stringify(projects),
    installed = JSON.stringify(projects),
    expected = projects.map(({ path }) => JSON.stringify({ path })).join("\n"),
  ) {
    program(
      "bin/pnpm",
      `
test "$COREPACK_ENABLE_NETWORK" = 0 && test "$PNPM_CONFIG_OFFLINE" = true &&
test "$PNPM_CONFIG_PM_ON_FAIL" = ignore && test "$PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN" = false &&
test "$PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS" = false || exit 98
case "$*" in
  lint*) exec ./node_modules/.bin/biome check . ;;
  --version) echo '${observed}' ;;
  *--lockfile-only*) printf '%s\\n' '${lock}' ;;
  'list --recursive --depth -1 --json') printf '%s\\n' '${installed}' ;;
  *--include-workspace-root*exec*) printf '%s\\n' '${expected}' ;;
  *) exit 99 ;;
esac`,
    );
  }
  function docker({ daemon = true, compose = true, postgres = true } = {}) {
    program(
      "bin/docker",
      `
case "$*" in
  'version --format {{.Server.Version}}') ${daemon ? "echo 29.0.0" : "exit 1"} ;;
  'compose version --short') ${compose ? "echo 5.0.0" : "exit 1"} ;;
  'image ls --digests --format {{.Repository}} {{.Digest}}')
    ${postgres ? `echo 'postgres ${image.split("@")[1]}'` : ":"}
    echo 'node sha256:${"b".repeat(64)}' ;;
  *) exit 99 ;;
esac`,
    );
  }
  pins();
  pnpm();
  docker();
  write(
    "pnpm-lock.yaml",
    "fixture consumed by the controlled pnpm subprocess\n",
  );
  write("pnpm-workspace.yaml", 'packages: ["apps/*", "packages/*"]\n');
  write("compose.yaml", `services:\n  postgres:\n    image: ${image}\n`);
  write("node_modules/@biomejs/biome/package.json", '{"version":"2.0.0"}');
  write("packages/example/package.json", '{"name":"@forge/example"}');
  write(
    "apps/api/package.json",
    '{"name":"@forge/api","dependencies":{"@forge/example":"workspace:*"}}',
  );
  mkdirSync(join(cwd, "apps/api/node_modules/@forge"), { recursive: true });
  symlinkSync(
    join(cwd, "packages/example"),
    join(cwd, "apps/api/node_modules/@forge/example"),
  );
  program(
    "node_modules/.bin/biome",
    `
if test "$1" = --version; then
  echo 'Version: 2.0.0'
else
  echo '{"summary":{"errors":0,"diagnosticsNotPrinted":0},"diagnostics":[],"command":"check"}'
fi`,
  );

  function run(...args: string[]) {
    const { error, status, stdout, stderr } = spawnSync(
      process.execPath,
      [cli, "--json", ...args],
      {
        cwd,
        env: { ...process.env, PATH: bin },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    assert.ifError(error);
    const report: {
      checks: CheckResult[];
      exitCode: number;
      mode?: string;
      runId: string;
      status: string;
    } = JSON.parse(stdout);
    assert.equal(status, report.exitCode);
    const check = (id: string) => {
      const result = report.checks.find((entry) => entry.id === id);
      assert(result, `No result for ${id}`);
      return result;
    };
    return { report, check, stdout, stderr };
  }
  return { cwd, run, write, program, pins, pnpm, docker, projects };
}

test("Doctor selects cumulative environment profiles and emits one saved JSON document", (t) => {
  const { cwd, run } = project(t);
  const fast = run("--doctor", "--profile", "fast");
  const standard = run("--doctor");
  const full = run("--doctor", "--profile", "full");
  assert.deepEqual(
    [fast.report.exitCode, standard.report.exitCode, full.report.exitCode],
    [0, 0, 2],
  );
  assert.equal(fast.check("env-node").status, "passed");
  assert.equal(fast.check("env-pnpm").status, "passed");
  assert.equal(standard.check("env-postgres-image").status, "passed");
  assert.equal(full.check("env-production-images").status, "passed");
  assert.equal(full.check("env-browser").status, "skipped");
  assert.match(full.check("env-browser").reason ?? "", /V07/);
  assert(!fast.report.checks.some(({ id }) => id === "env-docker"));
  assert(standard.report.checks.length > fast.report.checks.length);
  assert(full.report.checks.length > standard.report.checks.length);
  for (const { report, stdout } of [fast, standard, full]) {
    assert.equal(report.mode, "doctor");
    assert(report.checks.every(({ id }) => id.startsWith("env-")));
    assert.equal(
      readFileSync(
        join(cwd, ".forge/verification/runs", report.runId, "report.json"),
        "utf8",
      ),
      stdout,
    );
  }
  assert.equal(run("--doctor", "--check", "lint").report.exitCode, 3);
  assert.equal(run("--doctor", "--profile", "nonsense").report.exitCode, 3);
});

test("Node and pnpm mismatches block lint while independent probes continue", (t) => {
  const { pins, pnpm, run } = project(t);
  pins("1.2.3");
  const node = run("--profile", "standard");
  assert.equal(node.report.exitCode, 2);
  assert.deepEqual(
    node
      .check("env-node")
      .diagnostics.map(({ ruleId, expected, observed }) => [
        ruleId,
        expected,
        observed,
      ]),
    [["ENV-NODE-VERSION", "1.2.3", process.versions.node]],
  );
  assert.equal(node.check("lint").status, "blocked");
  assert.equal(node.check("env-docker").status, "passed");

  pins();
  pnpm("11.0.0");
  const packageManager = run("--check", "lint");
  assert.equal(packageManager.report.exitCode, 2);
  assert.equal(packageManager.check("lint").status, "blocked");
  assert.equal(
    packageManager.check("env-pnpm").diagnostics[0]?.ruleId,
    "ENV-PNPM-VERSION",
  );
  assert.equal(packageManager.check("env-biome").status, "passed");
});

test("inconsistent declarations and unrecognized output expose only validated versions", (t) => {
  const { write, pins, pnpm, run } = project(t);
  pins(process.versions.node, "1.2.3");
  write(
    "Dockerfile",
    `FROM node:${secret} AS node-runtime\nRUN npm install --global --ignore-scripts pnpm@1.2.3\n`,
  );
  pnpm(secret);
  const result = run("--doctor", "--profile", "fast", "--verbose");
  assert.equal(result.report.exitCode, 2);
  assert(
    result
      .check("env-node")
      .diagnostics.some(
        ({ ruleId, source }) =>
          ruleId === "ENV-TOOLCHAIN-PIN" && source?.includes(".nvmrc"),
      ),
  );
  assert(
    result
      .check("env-pnpm")
      .diagnostics.some(({ ruleId }) => ruleId === "ENV-TOOLCHAIN-PIN"),
  );
  assert(!`${result.stdout}${result.stderr}`.includes(secret));
});

test("missing required packages and executables have separate diagnostics from lockfile drift", (t) => {
  const { cwd, run, write } = project(t);
  rmSync(join(cwd, "node_modules/@biomejs/biome"), { recursive: true });
  rmSync(join(cwd, "node_modules/.bin/biome"));
  let result = run("--profile", "fast");
  assert.equal(result.report.exitCode, 2);
  assert.equal(
    result.check("env-dependencies").diagnostics[0]?.ruleId,
    "ENV-DEPENDENCY-MISSING",
  );
  assert.equal(
    result.check("env-biome").diagnostics[0]?.ruleId,
    "ENV-DEPENDENCY-MISSING",
  );
  assert.equal(result.check("env-lockfile").status, "passed");
  assert.equal(result.check("lint").status, "blocked");

  rmSync(join(cwd, "pnpm-lock.yaml"));
  assert.equal(
    run("--doctor", "--profile", "fast").check("env-lockfile").diagnostics[0]
      ?.ruleId,
    "ENV-LOCKFILE-MISMATCH",
  );
  write("pnpm-lock.yaml", "fixture\n");
  write(
    "apps/api/package.json",
    '{"name":"@forge/api","dependencies":{"@forge/example":"1.0.0"}}',
  );
  result = run("--doctor", "--profile", "fast");
  assert(
    result
      .check("env-lockfile")
      .diagnostics.some(
        ({ ruleId, source }) =>
          ruleId === "ENV-LOCKFILE-MISMATCH" &&
          source === "apps/api/package.json",
      ),
  );
});

test("missing Docker blocks container checks and leaves lint executable with targeted prerequisites", (t) => {
  const { cwd, run } = project(t);
  rmSync(join(cwd, "bin/docker"));
  const targeted = run("--check", "lint", "--check", "lint");
  assert.equal(targeted.report.exitCode, 0);
  assert.deepEqual(
    targeted.report.checks.map(({ id }) => id),
    ["env-node", "env-pnpm", "env-biome", "lint"],
  );
  const standard = run("--profile", "standard");
  assert.equal(standard.report.exitCode, 2);
  assert.equal(standard.check("lint").status, "passed");
  assert.equal(
    standard.check("env-docker").diagnostics[0]?.ruleId,
    "ENV-DOCKER-UNAVAILABLE",
  );
  assert.equal(standard.check("env-postgres-image").status, "blocked");
  assert.equal(standard.check("postgres-integration").status, "blocked");
  const shared = run("--check", "lint", "--check", "unit");
  assert.equal(
    shared.report.checks.filter(({ id }) => id === "env-pnpm").length,
    1,
  );
});

test("daemon access, Compose and image availability are distinct and raw failures stay private", (t) => {
  const { docker, run, program } = project(t);
  docker({ daemon: false });
  let result = run("--doctor");
  assert.equal(
    result.check("env-docker").diagnostics[0]?.ruleId,
    "ENV-DOCKER-DAEMON",
  );
  assert.equal(result.check("env-compose").status, "passed");
  assert.equal(result.check("env-postgres-image").status, "blocked");
  docker({ compose: false, postgres: false });
  result = run("--doctor");
  assert.equal(result.check("env-docker").status, "passed");
  assert.equal(
    result.check("env-compose").diagnostics[0]?.ruleId,
    "ENV-COMPOSE-UNAVAILABLE",
  );
  assert.equal(
    result.check("env-postgres-image").diagnostics[0]?.ruleId,
    "ENV-IMAGE-MISSING",
  );
  program("bin/docker", `echo '${secret}'; echo '${secret}' >&2; exit 1`);
  result = run("--doctor", "--verbose");
  assert.equal(result.report.exitCode, 2);
  assert(!`${result.stdout}${result.stderr}`.includes(secret));
});

test("Doctor reaches independent checks when pnpm cannot launch", (t) => {
  const { cwd, run } = project(t);
  rmSync(join(cwd, "bin/pnpm"));
  const result = run("--doctor");
  assert.equal(result.report.exitCode, 2);
  assert.equal(
    result.check("env-pnpm").diagnostics[0]?.ruleId,
    "ENV-PNPM-VERSION",
  );
  assert.equal(result.check("env-workspaces").status, "blocked");
  assert.equal(result.check("env-lockfile").status, "blocked");
  assert.equal(result.check("env-node").status, "passed");
  assert.equal(result.check("env-biome").status, "passed");
  assert.equal(result.check("env-compose").status, "passed");
});

test("workspace listings cover discovery, including newly added projects outside the default locations", (t) => {
  const { cwd, run, write, pnpm, projects } = project(t);
  const doctor = () => run("--doctor", "--profile", "fast");
  const baseline = doctor();
  assert.equal(baseline.check("env-workspaces").status, "passed");
  assert.equal(baseline.check("env-lockfile").status, "passed");
  assert.equal(baseline.check("env-dependencies").status, "passed");

  const previous = JSON.stringify(projects);
  const added = {
    name: "@forge/extension",
    path: join(cwd, "extensions/nested/tool"),
    devDependencies: { "@biomejs/biome": { version: "2.0.0" } },
  };
  write(
    "extensions/nested/tool/package.json",
    JSON.stringify({
      name: added.name,
      devDependencies: { "@biomejs/biome": "2.0.0" },
    }),
  );
  write(
    "extensions/nested/tool/node_modules/@biomejs/biome/package.json",
    '{"version":"2.0.0"}',
  );
  projects.push(added);
  pnpm(pnpmVersion, previous, previous);
  const omitted = doctor();
  assert.equal(omitted.report.exitCode, 2);
  assert.equal(omitted.check("env-workspaces").status, "passed");
  for (const id of ["env-lockfile", "env-dependencies"]) {
    assert.equal(
      omitted.check(id).diagnostics[0]?.ruleId,
      "ENV-WORKSPACE-ENUMERATION",
    );
  }

  pnpm();
  const complete = doctor();
  assert.equal(complete.report.exitCode, 0);
  assert.equal(complete.check("env-lockfile").status, "passed");
  assert.equal(complete.check("env-dependencies").status, "passed");
});

test("workspace checks fail closed on duplicate or inconsistent entries", (t) => {
  const { cwd, run, pnpm, projects } = project(t);
  const doctor = () => run("--doctor", "--profile", "fast");
  const [root, ...workspaces] = projects;
  assert(root);
  pnpm(
    pnpmVersion,
    JSON.stringify([...projects, root]),
    JSON.stringify([
      root,
      ...workspaces.map((entry) => ({ ...entry, name: "wrong-name" })),
    ]),
  );
  const result = doctor();
  assert.equal(result.report.exitCode, 2);
  for (const id of ["env-lockfile", "env-dependencies"]) {
    assert.equal(result.check(id).status, "error");
    assert.equal(
      result.check(id).diagnostics[0]?.ruleId,
      "ENV-WORKSPACE-ENUMERATION",
    );
  }

  pnpm(
    pnpmVersion,
    undefined,
    undefined,
    [...projects, root].map(({ path }) => JSON.stringify({ path })).join("\n"),
  );
  const duplicateDiscovery = doctor();
  assert.equal(duplicateDiscovery.report.exitCode, 2);
  assert.equal(duplicateDiscovery.check("env-workspaces").status, "error");
  assert.equal(duplicateDiscovery.check("env-lockfile").status, "blocked");
  assert.equal(duplicateDiscovery.check("env-dependencies").status, "blocked");

  pnpm();
  rmSync(join(cwd, "pnpm-workspace.yaml"));
  const missingConfiguration = doctor();
  assert.equal(missingConfiguration.report.exitCode, 2);
  assert.equal(missingConfiguration.check("env-workspaces").status, "error");
  assert.equal(missingConfiguration.check("env-lockfile").status, "blocked");
});

test("image probes reject ambiguous Compose images and unpinned Dockerfile stages", (t) => {
  const { write, run } = project(t);
  write(
    "compose.yaml",
    `services:\n  postgres:\n    image: ${image}\n    image: postgres:latest\n`,
  );
  write(
    "Dockerfile",
    `FROM node:${process.versions.node}-bookworm-slim@sha256:${"b".repeat(64)} AS node-runtime\nRUN npm install --global --ignore-scripts pnpm@${pnpmVersion}\nFROM nginx:latest AS frontend\n`,
  );
  const result = run("--doctor", "--profile", "full");
  assert.equal(
    result.check("env-postgres-image").diagnostics[0]?.ruleId,
    "ENV-IMAGE-UNVERIFIED",
  );
  assert.equal(
    result.check("env-production-images").diagnostics[0]?.ruleId,
    "ENV-IMAGE-UNVERIFIED",
  );
});
