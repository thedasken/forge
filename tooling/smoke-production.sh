#!/usr/bin/env bash
set -Eeuo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify "${1:-HEAD}^{commit}")
scratch=$(mktemp -d /tmp/forge-production-smoke.XXXXXX)
prefix="forge-prod-${scratch##*.}"
prefix=${prefix,,}
marker="forge-smoke-secret-$prefix"
export POSTGRES_DB=forge_smoke POSTGRES_USER=forge_smoke POSTGRES_PASSWORD="$marker"
export FORGE_HTTP_PORT=0 LOG_LEVEL=info

dc() {
  local project=$1 directory=$2
  shift 2
  docker compose -p "$prefix-$project" -f "$scratch/$directory/compose.prod.yaml" "$@"
}

cleanup() {
  local result=$?
  trap - EXIT
  for project in minimal full failure; do
    local directory=$project
    if [[ $project == failure ]]; then directory=full; fi
    if [[ -f $scratch/$directory/compose.prod.yaml ]]; then
      if (( result != 0 )); then dc "$project" "$directory" ps -a >&2 || true; fi
      dc "$project" "$directory" down --volumes --rmi local >/dev/null || result=1
      if docker image inspect "$prefix-$project-api:production" >/dev/null 2>&1; then
        docker image rm "$prefix-$project-api:production" >/dev/null || result=1
      fi
    fi
  done
  rm -rf -- "$scratch"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'echo "Production smoke check failed at line $LINENO" >&2' ERR

if [[ $(copier --version) != 'copier 9.19.1' ]]; then
  echo 'Install Copier 9.19.1 before running this check.' >&2
  exit 1
fi

echo "Using the checkout's shell runner with template and browser helper from $revision"
git -C "$root" show "$revision:tooling/smoke-production-browser.mjs" >"$scratch/browser.mjs"
npm install --prefix "$scratch" --no-audit --no-fund --save-exact playwright@1.65.2
"$scratch/node_modules/.bin/playwright" install chromium

verify() (
  local variant=$1 enabled=$2 ledger_count=$3
  compose() { dc "$variant" "$variant" "$@"; }
  sql() {
    compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At \
      -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"
  }
  request() {
    local expected=$1 path=$2 result
    shift 2
    result=$(curl --silent --show-error --max-time 10 --output "$scratch/body" \
      --write-out '%{http_code}' "$@" "$origin$path")
    if [[ $result != "$expected" ]]; then
      echo "$path returned $result, expected $expected" >&2
      return 1
    fi
  }
  wait_ready() {
    curl --fail --silent --show-error --max-time 45 --retry 20 --retry-delay 1 \
      --retry-all-errors "$origin/api/health/ready" >/dev/null
  }

  echo "Checking $variant from $revision"
  copier copy --quiet --defaults --vcs-ref "$revision" \
    --data "project_name=smoke-$variant" --data "include_example=$enabled" \
    "$root" "$scratch/$variant"
  grep -Fxq 'POSTGRES_PASSWORD=' "$scratch/$variant/.env.production.example"
  printf 'POSTGRES_PASSWORD=%s\n' "$marker" >"$scratch/$variant/apps/api/.env"
  printf 'VITE_FORGE_SMOKE_SECRET=%s\n' "$marker" >"$scratch/$variant/apps/web/.env.production.local"

  compose config --quiet
  compose up -d --build --wait --wait-timeout 90
  local origin="http://$(compose port frontend 8080)"
  local api_id postgres_id migration_id frontend_id
  api_id=$(compose ps -q api)
  postgres_id=$(compose ps -q postgres)
  migration_id=$(compose ps -aq migrate)
  frontend_id=$(compose ps -q frontend)
  test "$(docker inspect --format '{{.State.Health.Status}}' "$postgres_id")" = healthy
  test "$(docker inspect --format '{{.State.Status}}/{{.State.ExitCode}}/{{.HostConfig.RestartPolicy.Name}}' "$migration_id")" = exited/0/no
  test "$(docker inspect --format '{{.Image}}' "$migration_id")" = "$(docker inspect --format '{{.Image}}' "$api_id")"
  for container in "$api_id" "$postgres_id" "$migration_id"; do
    test "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$container")" = 0
  done
  test "$(compose exec -T api id -u)" = 1000
  test "$(compose exec -T frontend id -u)" != 0
  test "$(docker inspect --format '{{.Config.User}}' "$migration_id")" = node
  for container in "$api_id" "$migration_id" "$frontend_id"; do
    test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}/{{json .HostConfig.CapDrop}}/{{json .HostConfig.SecurityOpt}}' "$container")" = 'true/["ALL"]/["no-new-privileges:true"]'
  done
  for service in api frontend; do
    compose exec -T "$service" sh -ec '
      grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/1/status
      grep -Eq "^CapEff:[[:space:]]+0+$" /proc/1/status
    '
  done
  compose exec -T frontend sh -ec '
    mount_options=$(cut -d " " -f 2-4 /proc/mounts | sed -n "s|^/tmp tmpfs ||p")
    for option in rw nosuid nodev noexec; do
      case ",$mount_options," in
        *",$option,"*) ;;
        *) exit 1 ;;
      esac
    done
    test -s /tmp/nginx.pid
    test -w /tmp/nginx-client
    test -w /tmp/nginx-proxy
  '

  compose exec -T api node --input-type=module -e '
    import assert from "node:assert/strict";
    await import("@forge/contracts");
    assert.match(import.meta.resolve("@forge/contracts"), /\/dist\/index\.js$/);
    for (const name of ["tsx", "typescript", "vite", "vitest", "drizzle-kit"]) {
      assert.throws(() => import.meta.resolve(name), { code: "ERR_MODULE_NOT_FOUND" });
    }
  '
  for container in "$api_id" "$frontend_id"; do
    local image
    image=$(docker inspect --format '{{.Image}}' "$container")
    docker image inspect --format "$variant {{.Id}} {{.Size}} bytes" "$image"
    docker image inspect "$image" >"$scratch/image-inspect"
    docker history --no-trunc "$image" >>"$scratch/image-inspect"
    ! grep -Fq "$marker" "$scratch/image-inspect" || return 1
    docker run --rm --user 0:0 --entrypoint sh "$image" -ec '
      test -z "$(find / -xdev -name ".env*" -print)"
      for path in /app /srv/forge; do
        if [ -d "$path" ] && grep -rFq "$1" "$path"; then exit 1; fi
      done
    ' sh "$marker"
  done
  compose exec -T api sh -ec '
    test "$(node --version)" = v26.14.0
    test "$(readlink /proc/1/exe)" = "$(command -v node)"
    command -v npm >/dev/null
    for package in tsx typescript vite vitest drizzle-kit; do
      test -z "$(find /app/node_modules/.pnpm -maxdepth 1 -name "$package@*" -print)"
    done
    for tool in pnpm tsc; do
      if command -v "$tool"; then exit 1; fi
    done
    test ! -e src
    test ! -e /app/packages/contracts/src
    test ! -e dist/testing
    test -z "$(find drizzle -name "*_snapshot.json" -print)"
  '

  request 200 /api/health/live
  request 200 /api/health/ready
  request 404 /api
  request 200 /
  cp "$scratch/body" "$scratch/index"
  request 200 /health
  cmp "$scratch/index" "$scratch/body"
  local asset
  asset=$(node -e 'console.log(require("node:fs").readFileSync(process.argv[1], "utf8").match(/src="(\/assets\/[^"]+)"/)[1])' "$scratch/index")
  request 200 "$asset" --dump-header "$scratch/headers"
  grep -Eiq '^cache-control: .*immutable' "$scratch/headers"
  request 404 /assets/missing.js
  test "$(sql 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = "$ledger_count"
  local ledger
  ledger=$(sql 'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')
  compose run --rm --no-deps migrate
  test "$(sql 'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')" = "$ledger"

  # Exercise Nginx body buffering and the boundary shared with Fastify.
  node -e 'const json = JSON.stringify({ title: "" }); process.stdout.write(json.padEnd(1024 * 1024))' >"$scratch/request.json"
  local at_limit=404
  if [[ $enabled == true ]]; then at_limit=400; fi
  request "$at_limit" /api/tasks -H 'content-type: application/json' --data-binary @"$scratch/request.json"
  printf ' ' >>"$scratch/request.json"
  request 413 /api/tasks -H 'content-type: application/json' --data-binary @"$scratch/request.json"
  echo "Nginx forwarded 1 MiB and rejected 1 MiB + 1 byte for $variant"

  local task_id
  if [[ $enabled == true ]]; then
    request 201 /api/tasks -H 'content-type: application/json' --data '{"title":"Production smoke task"}'
    task_id=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).id' "$scratch/body")
    request 200 /api/tasks
    grep -Fq "$task_id" "$scratch/body"
    request 200 "/api/tasks/$task_id"
    request 200 "/api/tasks/$task_id" -X PATCH -H 'content-type: application/json' --data '{"completed":true}'
    grep -Fq '"completed":true' "$scratch/body"
  else
    request 404 /api/tasks
    request 404 /api/tasks -H 'content-type: application/json' --data '{"title":"Unexpected task"}'
    test "$(sql "SELECT to_regclass('public.tasks') IS NULL")" = t
  fi
  node "$scratch/browser.mjs" "$origin" "$variant"

  compose stop postgres
  request 200 /api/health/live
  request 503 /api/health/ready
  grep -Fxq '{"status":"unavailable"}' "$scratch/body"
  compose start postgres
  wait_ready
  test "$(compose ps -q api)" = "$api_id"

  sql "COMMENT ON DATABASE forge_smoke IS 'production smoke persistence';"
  local sessions_query="SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND client_addr IS NOT NULL AND backend_type='client backend'"
  test "$(sql "$sessions_query")" -gt 0
  compose stop api
  test "$(docker inspect --format '{{.State.ExitCode}}' "$api_id")" = 0
  test "$(sql "$sessions_query")" = 0
  # A stopped upstream returns a gateway error while the SPA remains available.
  local gateway_status
  gateway_status=$(curl --silent --show-error --max-time 8 --output /dev/null \
    --write-out '%{http_code}' "$origin/api/health/live")
  case "$gateway_status" in
    502|504) echo "Stopped API returned $gateway_status through Nginx for $variant" ;;
    *) echo "Expected a gateway error, got $gateway_status" >&2; return 1 ;;
  esac
  request 200 /health

  # Recreate API while Nginx keeps running to test Docker DNS re-resolution.
  compose up -d --no-deps --force-recreate api
  wait_ready
  test "$(compose ps -q api)" != "$api_id"
  test "$(compose ps -q frontend)" = "$frontend_id"

  compose down
  compose up -d --wait --wait-timeout 90
  origin="http://$(compose port frontend 8080)"
  request 200 /api/health/ready
  test "$(sql "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()")" = 'production smoke persistence'
  test "$(sql 'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')" = "$ledger"
  if [[ $enabled == true ]]; then
    request 200 "/api/tasks/$task_id"
    grep -Fq '"completed":true' "$scratch/body"
    request 204 "/api/tasks/$task_id" -X DELETE
    request 404 "/api/tasks/$task_id"
  else
    test "$(sql "SELECT to_regclass('public.tasks') IS NULL")" = t
  fi
  echo "Production smoke passed for $variant"
)

verify minimal false 0
verify full true 1

# Give the isolated failure project a fresh volume and deliberately invalid SQL.
printf '\n--> statement-breakpoint\nINVALID SQL;\n' >>"$scratch/full/apps/api/drizzle/0000_tasks.sql"
if dc failure full up -d --build api >"$scratch/failed-migration" 2>&1; then
  echo 'An invalid migration allowed API startup.' >&2
  exit 1
fi
grep -Fq "didn't complete successfully" "$scratch/failed-migration"
failed_migration=$(dc failure full ps -aq migrate)
blocked_api=$(dc failure full ps -aq api)
test "$(docker inspect --format '{{.State.Status}}/{{.State.ExitCode}}/{{.RestartCount}}' "$failed_migration")" = exited/1/0
test "$(docker inspect --format '{{.State.Status}}' "$blocked_api")" = created
dc failure full logs --no-log-prefix migrate >"$scratch/migration-log"
grep -Fq postgres_migration_failed "$scratch/migration-log"
if grep -Fq -e "$marker" -e 'INVALID SQL' "$scratch/migration-log"; then
  echo 'Migration diagnostics exposed sensitive inputs.' >&2
  exit 1
fi
echo 'Failed migration blocked API startup.'
