#!/usr/bin/env bash
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify "${1:-HEAD}^{commit}")
scratch=$(mktemp -d "${TMPDIR:-/tmp}/forge-verification-smoke.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

verify() (
  local variant=$1 enabled=$2
  local project="$scratch/$variant"
  for dir in "$project" "$project-repeat"; do
    copier copy --quiet --defaults --vcs-ref "$revision" \
      --data "project_name=verify-$variant" --data "include_example=$enabled" "$root" "$dir"
  done
  diff -qr "$project" "$project-repeat"

  cd "$project"
  git init -q -b main
  git add .
  git -c user.name='Forge verification smoke' -c user.email=smoke@forge.test \
    -c commit.gpgsign=false commit -qm 'Initialize generated application'
  pnpm install --frozen-lockfile
  pnpm test:verification
  printf '%s\n' "Checking pnpm exit codes, stdout, artifact content and Git state ($variant)"

  expect_run() {
    local expected=$1 name=$2 code=0
    shift 2
    pnpm "$@" --json >"$scratch/$variant-$name.json" || code=$?
    if [[ $code != "$expected" ]]; then
      cat "$scratch/$variant-$name.json" >&2
      echo "Expected $expected from pnpm $*, received $code" >&2
      return 1
    fi
  }

  cp package.json "$scratch/$variant-package"
  cp pnpm-lock.yaml "$scratch/$variant-lockfile"
  cp .git/index "$scratch/$variant-clean-index"

  pnpm verify:doctor --profile fast
  expect_run 0 doctor-fast verify:doctor --profile fast
  doctor_standard=0
  pnpm verify:doctor --json >"$scratch/$variant-doctor-standard.json" || doctor_standard=$?
  [[ $doctor_standard == 0 || $doctor_standard == 2 ]]
  expect_run 2 doctor-full verify:doctor --profile full --verbose
  expect_run 0 targeted verify --check lint --verbose
  pnpm contracts:check
  pnpm verify --check contracts
  expect_run 0 contracts verify --check contracts
  expect_run 2 fast verify:fast
  expect_run 2 standard verify
  expect_run 2 full verify:full
  expect_run 0 list verify:list
  expect_run 3 invalid verify --check nonexistent
  git_status=$(git --no-optional-locks status --porcelain --untracked-files=all)
  test -z "$git_status"
  cmp package.json "$scratch/$variant-package"
  cmp pnpm-lock.yaml "$scratch/$variant-lockfile"
  cmp .git/index "$scratch/$variant-clean-index"

  mv pnpm-lock.yaml "$scratch/$variant-moved-lock"
  expect_run 2 no-lock verify:doctor --profile fast
  test ! -e pnpm-lock.yaml
  mv "$scratch/$variant-moved-lock" pnpm-lock.yaml
  mv node_modules "$scratch/$variant-moved-modules"
  expect_run 2 no-modules verify:doctor --profile fast
  test ! -e node_modules
  mv "$scratch/$variant-moved-modules" node_modules

  mkdir -p "$scratch/no-docker"
  cat >"$scratch/no-docker/docker" <<'SH'
#!/bin/sh
echo 'simulated Docker failure' >&2
exit 127
SH
  chmod +x "$scratch/no-docker/docker"
  PATH="$scratch/no-docker:$PATH" expect_run 2 no-docker verify
  PATH="$scratch/no-docker:$PATH" expect_run 0 contracts-no-docker verify --check contracts

  routes=apps/api/src/modules/health/interface/http/routes.ts
  cp "$routes" "$scratch/$variant-original-routes"
  sed 's|"/health/live"|"/health/live-staged"|' "$scratch/$variant-original-routes" >"$routes"
  git add "$routes"
  sed 's|"/health/live"|"/health/live-worktree"|' "$scratch/$variant-original-routes" >"$routes"
  cp .git/index "$scratch/$variant-contract-index"
  expect_run 1 contracts-drift verify --check contracts
  expect_run 1 native-drift contracts:check
  pnpm contracts:generate
  grep -Fq '"/api/health/live-worktree"' packages/client/generated/openapi.json
  expect_run 0 contracts-dirty verify --check contracts
  cmp .git/index "$scratch/$variant-contract-index"
  obsolete=packages/client/generated/obsolete.ts
  echo '// removed endpoint' >"$obsolete"
  rm packages/client/test/generated/client.ts
  expect_run 1 contracts-inventory verify --check contracts
  rm "$obsolete"
  cp "$scratch/$variant-original-routes" "$routes"
  pnpm contracts:generate
  # Restore only the index in this disposable smoke project.
  cp "$scratch/$variant-clean-index" .git/index
  # Change the expected Node pin in this disposable project only.
  node --input-type=module -e '
    import { readFileSync, writeFileSync } from "node:fs";
    const path = "package.json";
    const pkg = JSON.parse(readFileSync(path, "utf8"));
    pkg.engines.node = "0.0.0";
    writeFileSync(path, JSON.stringify(pkg));
  '
  mismatch_exit=0
  node tooling/verification/cli.ts --check lint --json >"$scratch/$variant-mismatch.json" || mismatch_exit=$?
  test "$mismatch_exit" = 2
  cp "$scratch/$variant-package" package.json
  test -z "$(git --no-optional-locks status --porcelain --untracked-files=all)"
  cmp .git/index "$scratch/$variant-clean-index"

  # Architecture fitness functions: real dependency-cruiser analysis offline,
  # real violations in both variants, and preservation of the worktree.
  fingerprint() {
    git ls-files -z | xargs -0 sha256sum
    sha256sum .git/index pnpm-lock.yaml package.json
    find node_modules -type f -printf '%p %s %T@\n' | sort
  }
  fingerprint >"$scratch/$variant-arch-before"
  unshare -Urn pnpm architecture:check
  PATH="$scratch/no-docker:$PATH" expect_run 0 architecture verify --check architecture
  unshare -Urn pnpm architecture:check --json >"$scratch/$variant-architecture-native.json"
  reset_project() {
    git checkout -q -- .
    git clean -fdq
    # Only this cleanup refreshes the index stat cache; restore the clean copy.
    cp "$scratch/$variant-clean-index" .git/index
  }
  arch_case() {
    local name=$1 rule=$2 code=${3:-1} status=${4:-failed}
    cp .git/index "$scratch/$variant-arch-index"
    expect_run "$code" "arch-$name" verify --check architecture
    cmp .git/index "$scratch/$variant-arch-index"
    node --input-type=module - "$scratch/$variant-arch-$name.json" "$rule" "$status" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [file, rule, status] = process.argv.slice(2);
const report = JSON.parse(readFileSync(file, "utf8"));
const check = report.checks.find(({ id }) => id === "architecture");
assert.equal(check.status, status);
assert(check.diagnostics.some(({ ruleId }) => ruleId === rule), `${rule} not reported`);
assert(!check.diagnostics.some(({ ruleId }) => ruleId === "ARCH-GRAPH-INCOMPLETE"));
JS
    reset_project
  }
  health=apps/api/src/modules/health/interface/http/routes.ts
  printf 'import "../../../../app.js";\n' | cat - "$health" >"$health.new" && mv "$health.new" "$health"
  arch_case backend-layer ARCH-04
  mkdir -p apps/api/src/modules/probe/domain
  printf 'import "zod";\nexport const probe = 1;\n' >apps/api/src/modules/probe/domain/probe.ts
  arch_case new-module-domain ARCH-02
  for module in probe-a probe-b; do
    mkdir -p "apps/api/src/modules/$module/application" "apps/api/src/modules/$module/infrastructure"
    printf 'export const value = 1;\n' >"apps/api/src/modules/$module/application/value.ts"
    printf 'export { value } from "./application/value.js";\n' >"apps/api/src/modules/$module/index.ts"
  done
  printf 'import { value } from "../../probe-b/index.js";\nexport const adapter = value;\n' >apps/api/src/modules/probe-a/infrastructure/adapter.ts
  printf 'import { value } from "../../probe-a/index.js";\nexport const adapter = value;\n' >apps/api/src/modules/probe-b/infrastructure/adapter.ts
  arch_case module-cycle ARCH-06
  mkdir -p apps/web/src/features/probe
  printf 'export const probe = 1;\n' >apps/web/src/features/probe/index.ts
  printf 'export const secret = 1;\n' >apps/web/src/features/probe/private.ts
  printf 'import { secret } from "@/features/probe/private";\nexport const probe = secret;\n' >apps/web/src/features/health/probe-use.ts
  arch_case feature-private ARCH-10
  printf 'export const load = () => fetch("/api/health/live");\n' >apps/web/src/features/health/direct-http.ts
  arch_case direct-http ARCH-13
  printf 'import "../../../api/src/app.js";\nexport const leak = 1;\n' >apps/web/src/lib/leak.ts
  arch_case frontend-backend ARCH-07
  printf 'import "left-pad";\nexport const pad = 1;\n' >apps/api/src/platform/pad.ts
  arch_case undeclared-dependency ARCH-12
  # Review follow-up: indirect public exports, implicit composition roots,
  # production imports of integration or tooling helpers, unanalyzable dynamics.
  mkdir -p apps/api/src/modules/probe-a/infrastructure apps/api/src/modules/probe-a/application apps/api/src/modules/probe-b/infrastructure
  printf 'export const secret = 1;\n' >apps/api/src/modules/probe-a/infrastructure/secret.ts
  printf 'export const value = 1;\n' >apps/api/src/modules/probe-a/application/value.ts
  printf 'import { secret } from "./infrastructure/secret.js";\nimport { value } from "./application/value.js";\nconst exposed = secret;\nexport { exposed as probeSecret, value };\n' >apps/api/src/modules/probe-a/index.ts
  printf 'import { probeSecret } from "../../probe-a/index.js";\nexport const adapter = probeSecret;\n' >apps/api/src/modules/probe-b/infrastructure/adapter.ts
  arch_case indirect-export ARCH-05
  printf 'export const billing = 1;\n' >apps/api/src/billing.ts
  arch_case root-level-service ARCH-LAYOUT
  printf 'export const helper = 1;\n' >apps/api/integration/helper.ts
  printf 'import "../integration/helper.js";\n' | cat - apps/api/src/app.ts >apps/api/src/app.ts.new && mv apps/api/src/app.ts.new apps/api/src/app.ts
  arch_case integration-helper ARCH-04
  printf 'export const load = (name: string) => import(name);\n' >apps/web/src/lib/dynamic-load.ts
  arch_case dynamic-computed ARCH-DYNAMIC-UNANALYZED 2 error
  # A new module and feature that follow the layout need no verifier change.
  mkdir -p apps/api/src/modules/probe/domain apps/web/src/features/probe
  printf 'export const probe = 1;\n' >apps/api/src/modules/probe/domain/probe.ts
  printf 'export const probe = 1;\n' >apps/web/src/features/probe/index.ts
  cp .git/index "$scratch/$variant-arch-index"
  expect_run 0 arch-new-valid verify --check architecture
  cmp .git/index "$scratch/$variant-arch-index"
  reset_project
  fingerprint >"$scratch/$variant-arch-after"
  cmp "$scratch/$variant-arch-before" "$scratch/$variant-arch-after"

  fixture=tooling/typecheck.ts
  printf '\ndebugger;\n' >>"$fixture"
  git add "$fixture"
  printf '\n// Unstaged edit\n' >>"$fixture"
  printf 'export const untracked = true;\n' >tooling/untracked.ts
  cp "$fixture" "$scratch/$variant-source"
  cp tooling/untracked.ts "$scratch/$variant-untracked"
  cp .git/index "$scratch/$variant-index"
  expect_run 1 violation verify --check lint
  expect_run 2 mixed verify:fast
  cmp "$fixture" "$scratch/$variant-source"
  cmp tooling/untracked.ts "$scratch/$variant-untracked"
  cmp .git/index "$scratch/$variant-index"

  node --input-type=module - "$scratch/$variant" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const prefix = process.argv[2];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const readCase = (name) => read(`${prefix}-${name}.json`);
const ids = new Set();
function checkRun(name, selection, status, complete, exitCode) {
  const report = readCase(name);
  assert.equal(report.schemaVersion, 1);
  assert.match(report.runId, /^[0-9a-f-]{36}$/);
  assert(!ids.has(report.runId));
  ids.add(report.runId);
  assert.deepEqual(report.selection, selection);
  assert.deepEqual([report.status, report.complete, report.exitCode], [status, complete, exitCode]);
  assert(Number.isFinite(Date.parse(report.startedAt)));
  assert(report.durationMs >= 0);
  assert.deepEqual(read(`.forge/verification/runs/${report.runId}/report.json`), report);
  const checkIds = report.checks.map(({ id }) => id);
  assert.equal(new Set(checkIds).size, checkIds.length);
  for (const [status, count] of Object.entries(report.summary)) {
    assert.equal(report.checks.filter((check) => check.status === status).length, count);
  }
  return report.checks;
}
const selection = { targets: ["lint"] };
const targeted = checkRun("targeted", selection, "passed", true, 0);
assert.deepEqual(targeted.map(({ id, status }) => [id, status]), [
  ["env-node", "passed"], ["env-pnpm", "passed"], ["env-biome", "passed"], ["lint", "passed"],
]);
const lintMs = targeted.find(({ id }) => id === "lint").durationMs;
console.log(`Targeted lint ${readCase("targeted").durationMs} ms, lint subprocess ${lintMs} ms`);
for (const profile of ["fast", "standard", "full"]) {
  const name = `doctor-${profile}`;
  const report = readCase(name);
  assert.equal(report.mode, "doctor");
  const checks = checkRun(name, { profile }, report.exitCode === 0 ? "passed" : "incomplete", report.exitCode === 0, report.exitCode);
  assert(checks.every(({ id }) => id.startsWith("env-")));
  if (profile === "full") assert(checks.some(({ id, status }) => id === "env-browser" && status === "skipped"));
  console.log(`Doctor ${profile} ${report.durationMs} ms, exit ${report.exitCode}`);
}
const noLock = readCase("no-lock");
assert(noLock.checks.find(({ id }) => id === "env-lockfile").diagnostics.some(({ ruleId, source }) =>
  ruleId === "ENV-LOCKFILE-MISMATCH" && source === "pnpm-lock.yaml"));
assert.equal(noLock.checks.find(({ id }) => id === "env-dependencies").status, "passed");
const noModules = readCase("no-modules");
assert.equal(noModules.checks.find(({ id }) => id === "env-dependencies").status, "error");
const noDocker = readCase("no-docker");
assert.equal(noDocker.checks.find(({ id }) => id === "env-docker").status, "error");
assert.equal(noDocker.checks.find(({ id }) => id === "lint").status, "passed");
assert.equal(noDocker.checks.find(({ id }) => id === "contracts").status, "passed");
const contractSelection = { targets: ["contracts"] };
for (const name of ["contracts", "contracts-no-docker", "contracts-dirty"]) {
  const checks = checkRun(name, contractSelection, "passed", true, 0);
  assert.deepEqual(checks.map(({ id }) => id), [
    "env-node", "env-pnpm", "env-workspaces", "env-lockfile", "env-dependencies", "contracts",
  ]);
}
const architectureSelection = { targets: ["architecture"] };
for (const name of ["architecture", "arch-new-valid"]) {
  const checks = checkRun(name, architectureSelection, "passed", true, 0);
  assert.deepEqual(checks.map(({ id }) => id), [
    "env-node", "env-pnpm", "env-workspaces", "env-lockfile", "env-dependencies", "architecture",
  ]);
}
const architecture = readCase("architecture").checks.at(-1);
assert(architecture.diagnostics.length >= 3 &&
  architecture.diagnostics.every(({ ruleId }) => ruleId === "ARCH-EXCEPTION-APPLIED"));
assert.deepEqual(read(`${prefix}-architecture-native.json`).checks.at(-1).diagnostics, architecture.diagnostics);
console.log(`Targeted architecture ${readCase("architecture").durationMs} ms, subprocess ${architecture.durationMs} ms`);
const drift = checkRun("contracts-drift", contractSelection, "failed", true, 1).at(-1);
assert.deepEqual(readCase("native-drift").checks.at(-1).diagnostics, drift.diagnostics);
assert(drift.diagnostics.some(({ ruleId }) => ruleId === "CONTRACT-DRIFT"));
const inventory = checkRun("contracts-inventory", contractSelection, "failed", true, 1).at(-1);
assert(inventory.diagnostics.some(({ ruleId, file }) =>
  ruleId === "CONTRACT-MISSING" && file === "packages/client/test/generated/client.ts"));
assert(inventory.diagnostics.some(({ ruleId, file }) =>
  ruleId === "CONTRACT-EXTRA" && file === "packages/client/generated/obsolete.ts"));
assert.equal(noDocker.checks.find(({ id }) => id === "postgres-integration").status, "blocked");
const mismatch = readCase("mismatch");
assert.equal(mismatch.checks.find(({ id }) => id === "lint").status, "blocked");
assert(mismatch.checks.find(({ id }) => id === "env-node").diagnostics.some(({ ruleId }) => ruleId === "ENV-NODE-VERSION"));
let previous = [];
for (const profile of ["fast", "standard", "full"]) {
  const checks = checkRun(profile, { profile }, "incomplete", false, 2);
  assert(checks.some(({ id, status }) => id === "lint" && status === "passed"));
  assert(checks.some(({ required, status, reason }) => required && status === "skipped" && reason));
  assert.equal(checks.find(({ id }) => id === "contracts")?.status,
    profile === "fast" ? undefined : "passed");
  assert(checks.length > previous.length);
  for (const id of previous) assert(checks.some((check) => check.id === id));
  previous = checks.map(({ id }) => id);
}
assert.deepEqual(readCase("list").map(({ id }) => id), previous);
assert.equal(readCase("invalid").exitCode, 3);
const violation = checkRun("violation", selection, "failed", true, 1).find(({ id }) => id === "lint");
assert(violation.diagnostics.some(({ ruleId }) => ruleId === "lint/suspicious/noDebugger"));
const mixed = checkRun("mixed", { profile: "fast" }, "incomplete", false, 2);
assert(mixed.some(({ id, status }) => id === "lint" && status === "failed"));
JS
)

verify minimal false
verify tasks true
cmp "$scratch/minimal/pnpm-lock.yaml" "$scratch/tasks/pnpm-lock.yaml"
