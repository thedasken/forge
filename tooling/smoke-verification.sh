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

  expect_run 0 targeted verify --check lint --verbose
  expect_run 2 fast verify:fast
  expect_run 2 standard verify
  expect_run 2 full verify:full
  expect_run 0 list verify:list
  expect_run 3 invalid verify --check nonexistent
  test -z "$(git --no-optional-locks status --porcelain --untracked-files=all)"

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
assert.deepEqual(targeted.map(({ id, status }) => [id, status]), [["lint", "passed"]]);
let previous = [];
for (const profile of ["fast", "standard", "full"]) {
  const checks = checkRun(profile, { profile }, "incomplete", false, 2);
  assert(checks.some(({ id, status }) => id === "lint" && status === "passed"));
  assert(checks.some(({ required, status, reason }) => required && status === "skipped" && reason));
  assert(checks.length > previous.length);
  for (const id of previous) assert(checks.some((check) => check.id === id));
  previous = checks.map(({ id }) => id);
}
assert.deepEqual(readCase("list").map(({ id }) => id), previous);
assert.equal(readCase("invalid").exitCode, 3);
const [violation] = checkRun("violation", selection, "failed", true, 1);
assert(violation.diagnostics.some(({ ruleId }) => ruleId === "lint/suspicious/noDebugger"));
const mixed = checkRun("mixed", { profile: "fast" }, "incomplete", false, 2);
assert(mixed.some(({ id, status }) => id === "lint" && status === "failed"));
JS
)

verify minimal false
verify tasks true
cmp "$scratch/minimal/pnpm-lock.yaml" "$scratch/tasks/pnpm-lock.yaml"
