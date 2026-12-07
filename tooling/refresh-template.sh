#!/usr/bin/env bash
set -euo pipefail

refresh_lockfile=false
if [[ ${1:-} == --lockfile ]]; then
  refresh_lockfile=true
  shift
fi
if (( $# != 0 )); then
  echo 'Usage: tooling/refresh-template.sh [--lockfile]' >&2
  exit 2
fi

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
template=templates/fullstack-typescript
revision=$(git -C "$root" rev-parse --verify HEAD)
if [[ -n $(git -C "$root" status --porcelain --untracked-files=all -- copier.yml "$template") ]]; then
  echo 'Commit changes to copier.yml and the template before refreshing from HEAD.' >&2
  exit 1
fi
if [[ $(copier --version) != 'copier 9.19.1' ]]; then
  echo 'Install Copier 9.19.1 before refreshing.' >&2
  exit 1
fi

scratch=$(mktemp -d /tmp/forge-template-refresh.XXXXXX)
trap 'rm -rf -- "$scratch"' EXIT

render() {
  local variant=$1
  shift
  copier copy --quiet --defaults --vcs-ref "$revision" \
    --data "project_name=refresh-$variant" "$@" "$root" "$scratch/$variant"
}

echo "Refreshing template artifacts from $revision"
render full --data include_example=true
render minimal

if [[ $refresh_lockfile == true ]]; then
  (cd "$scratch/full" && pnpm install --lockfile-only --no-frozen-lockfile)
  cp -- "$scratch/full/pnpm-lock.yaml" "$scratch/minimal/pnpm-lock.yaml"
fi

for variant in full minimal; do
  (
    cd "$scratch/$variant"
    pnpm install --frozen-lockfile
    pnpm contracts:generate
  )
done

client=packages/client
mkdir -p "$scratch/artifacts/$client/generated" "$scratch/artifacts/$client/test/generated"
for file in client.ts openapi.json; do
  cmp "$scratch/full/$client/test/generated/$file" "$scratch/minimal/$client/test/generated/$file"
  cp -- "$scratch/full/$client/test/generated/$file" "$scratch/artifacts/$client/test/generated/$file"
  cp -- "$scratch/full/$client/generated/$file" "$scratch/artifacts/$client/generated/{% if include_example %}$file{% endif %}"
  cp -- "$scratch/minimal/$client/generated/$file" "$scratch/artifacts/$client/generated/{% if not include_example %}$file{% endif %}"
done
if [[ $refresh_lockfile == true ]]; then
  cp -- "$scratch/full/pnpm-lock.yaml" "$scratch/artifacts/pnpm-lock.yaml"
fi

# Publish only after both generations and the shared fixture comparison succeed.
cd "$scratch/artifacts"
while IFS= read -r -d '' artifact; do
  if ! cmp -s "$artifact" "$root/$template/$artifact"; then
    cp -- "$artifact" "$root/$template/$artifact"
    echo "Refreshed ${artifact#./}"
  fi
done < <(find . -type f -print0)
