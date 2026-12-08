#!/usr/bin/env bash
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify "${1:-HEAD}^{commit}")
scratch=$(mktemp -d "${TMPDIR:-/tmp}/forge-template-smoke.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

if [[ $(copier --version) != 'copier 9.19.1' ]]; then
  echo 'Install Copier 9.19.1 before running this check.' >&2
  exit 1
fi

if copier copy --quiet --defaults --vcs-ref "$revision" \
  --data 'project_name=../invalid' "$root" "$scratch/invalid" >"$scratch/invalid.log" 2>&1; then
  echo 'Copier accepted an invalid project name.' >&2
  exit 1
fi
grep -Fq 'Use 1–48 lowercase letters' "$scratch/invalid.log"

verify() (
  local variant=$1
  shift
  echo "Checking $variant from $revision"
  copier copy --quiet --defaults --vcs-ref "$revision" \
    --data "project_name=smoke-$variant" "$@" "$root" "$scratch/$variant"
  cd "$scratch/$variant"

  test ! -e .git
  test ! -e spikes
  test ! -e tickets
  test ! -e docs/adr
  test ! -e copier.yml
  test -z "$(find . -type l -print -quit)"
  if grep -Fq 'spikes/fastify' pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json; then
    echo 'Found a spike workspace reference.' >&2
    exit 1
  fi
  grep -Fxq "_src_path: $root" .copier-answers.yml
  local description
  description=$(git -C "$root" describe --tags --always "$revision")
  grep -Fxq -e "_commit: $description" -e "_commit: '$description'" .copier-answers.yml
  grep -Fxq "project_name: smoke-$variant" .copier-answers.yml
  if [[ $variant == full ]]; then
    grep -Fxq 'include_example: true' .copier-answers.yml
  else
    grep -Fxq 'include_example: false' .copier-answers.yml
  fi

  node --input-type=module - "$variant" <<'JS'
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const full = process.argv[2] === "full";
const read = (path) => readFileSync(path, "utf8");
const { paths } = JSON.parse(read("packages/client/generated/openapi.json"));
const journal = JSON.parse(read("apps/api/drizzle/meta/_journal.json"));
assert.deepEqual(Object.keys(paths).sort(), [
  "/api/health/live",
  "/api/health/ready",
  ...(full ? ["/api/tasks", "/api/tasks/{id}"] : []),
]);
assert.equal(journal.entries.length, full ? 1 : 0);

for (const path of [
  "apps/api/src/modules/tasks",
  "apps/api/drizzle/0000_tasks.sql",
  "apps/api/drizzle/meta/0000_snapshot.json",
  "apps/web/src/features/tasks",
  "apps/web/test/tasks.test.tsx",
  "packages/contracts/src/tasks.ts",
]) {
  assert.equal(existsSync(path), full, path);
}

if (!full) {
  assert.deepEqual(readdirSync("apps/api/drizzle"), ["meta"]);
  assert.deepEqual(readdirSync("apps/api/drizzle/meta"), ["_journal.json"]);
  for (const path of [
    "apps/api/src/platform/database/schema.ts",
    "apps/web/src/app/app-routes.tsx",
    "packages/client/generated/client.ts",
    "README.md",
    "ARCHITECTURE.md",
    "CONVENTIONS.md",
  ]) {
    assert.doesNotMatch(read(path), /tasks/i, path);
  }
}
JS

  git init -q -b main
  git add .
  git -c user.name='Forge smoke check' -c user.email=smoke@forge.test \
    -c commit.gpgsign=false commit -qm 'Initialize generated application'
  test -z "$(git remote)"
  pnpm install --frozen-lockfile
  pnpm lint
  pnpm typecheck
  pnpm test
  pnpm --filter @forge/api test:integration
  pnpm build
  pnpm contracts:check
  pnpm contracts:check
  test -z "$(git status --porcelain --untracked-files=all)"
)

verify minimal
verify full --data include_example=true
