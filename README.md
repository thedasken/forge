# Forge — Foundation

Forge generates independent fullstack TypeScript applications. The default
foundation includes Fastify, PostgreSQL, React and the generated health
client. You can also include a Tasks CRUD example. Forge owns the template.
Each generated application owns its Git history, dependencies and deployment.

## Prerequisites

- Generation uses Git 2.27+, Python 3.10+ and Copier 9.19.1.
- Development and template checks use Node.js 26.14.0 LTS and pnpm 12.26.0.
  Install pnpm with `npm install --global pnpm@12.26.0`.
- PostgreSQL checks use Docker with the Compose plugin. Production builds also
  use BuildKit. The production smoke check requires npm, curl and Chromium's
  OS dependencies and installs Playwright 1.65.2 into a temporary directory.

## Install Copier

Use Python 3.10 or newer and Git 2.27 or newer. Install the pinned
[Copier 9.19.1 release](https://pypi.org/project/copier/9.19.1/) with either command.

```sh
uv tool install copier==9.19.1
# Or
pipx install copier==9.19.1
```

The template uses built-in Copier and Jinja features. It requires no
`--trust` flag, custom extensions or post-copy commands. See the upstream
[template configuration documentation](https://github.com/copier-org/copier/blob/v9.19.1/docs/configuring.md).

## Generate an application

For applications you intend to keep, use the canonical Forge GitHub URL and
an explicit release tag or commit SHA. The v0.1.0 command requires the tag
to be available on GitHub.

```sh
source=https://github.com/thedasken/forge.git
revision=v0.1.0
copier copy --vcs-ref "$revision" "$source" ../my-app
```

Copier asks for `project_name` and `include_example`. Use 1–48 lowercase
ASCII letters, digits and single hyphens for the name. Start with a letter
and end with a letter or digit. The example defaults to false.

For non-interactive generation, pass the name using `--data` and accept
defaults with `--defaults`. Set `include_example=true` to include Tasks.

```sh
copier copy --vcs-ref "$revision" --defaults \
  --data project_name=my-app "$source" ../my-app

copier copy --vcs-ref "$revision" --defaults \
  --data project_name=my-tasks --data include_example=true "$source" ../my-tasks
```

Each output has its own README for initializing Git, installing dependencies,
starting PostgreSQL, applying migrations, running the API and frontend, and
running the workspace checks. Commit the generated `.copier-answers.yml` to
retain the template revision and answers. Copier records the template source
as `_src_path`. The GitHub URL lets collaborators identify and access the same
source on another machine. An absolute path recorded from a local checkout
may only work on the original machine. Keep the metadata as Copier generates
it. Automated template upgrades are deferred.

## Maintain the template

Read [SPEC.md](SPEC.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[CONVENTIONS.md](CONVENTIONS.md), and the [ticket backlog](tickets/README.md).
The application source lives under `templates/fullstack-typescript`.

### Generate from a local checkout

For template development, generate from a committed local revision into a
directory outside Forge. The smoke and refresh scripts use this workflow.

```sh
revision=$(git rev-parse HEAD)
copier copy --vcs-ref "$revision" "$PWD" ../forge-dev-app
```

### Refresh generated artifacts

Use Copier 9.19.1, Node.js 26.14.0 and pnpm 12.26.0. Commit the template inputs
first. The script reads `HEAD` and rejects staged, unstaged or untracked
changes to the template or `copier.yml` so it uses the intended inputs.

```sh
./tooling/refresh-template.sh
```

The script generates both variants in temporary directories, installs from
the shared frozen lockfile and runs each variant's `pnpm contracts:generate`.
It copies back the OpenAPI and Orval files and the shared contract test
fixtures after both variants succeed and the fixtures agree.

After changing dependency manifests, commit the intended changes with exact
versions and run `./tooling/refresh-template.sh --lockfile`. This passes the
existing lockfile to pnpm for re-resolution where the manifests require it
and checks frozen installation in both variants before publishing the
updated lockfile. Review and commit any artifact changes before repeating
the command or running verification.

### Update dependencies

Forge's [Renovate configuration](renovate.json) covers the template's npm
manifests, including the pins in `package.json.jinja`, and pinned
Dockerfile and Compose images, Node.js and pnpm declarations, the minimum
Copier version and the production smoke runner's Playwright pin. Each generated
repository receives its own configuration. Both policies keep exact versions,
pin Docker digests and leave merges to maintainers. Related non-major React,
Tailwind, Node and pnpm updates can share a PR. Major updates stay separate.

Review each update before merging. Keep the Node engine, `.nvmrc` and Docker
base tag aligned, and keep the manifest and Dockerfile pnpm pins aligned.
Check the Node release line is still LTS. Update matching documentation,
the Copier version guards in the three platform scripts and the expected Node
version in the production smoke assertion when those pins change. These prose
versions and shell assertions, the Biome schema URL, shadcn source copied
into the template and the historical Fastify spike are maintained manually.
Review the versioned pnpm build approvals in `pnpm-workspace.yaml` when a
dependency's install script changes.

In Forge, Renovate associates the workspace packages with their shared lockfile
but skips lockfile writes because the root manifest needs Copier rendering.
Commit updated manifests before running `tooling/refresh-template.sh --lockfile`.
Generated applications have a plain root manifest and let Renovate update the
shared lockfile directly. Review and commit any refreshed lockfile and contracts. Run both smoke
checks against the resulting commit. Renovate configuration alone does not
activate a bot or refresh generated artifacts.

### Verify a committed revision

The smoke check generates both variants from the selected commit, initializes
independent Git repositories in temporary directories, and runs the application
checks. It leaves the template untouched. Docker with Compose is required
for the PostgreSQL integration tests.

```sh
./tooling/smoke-template.sh HEAD
```

### Verify production deployments

Both generated variants include a standalone production Compose file. See the
generated README for deployment commands and security boundaries. To verify a
committed Forge revision, use Copier 9.19.1, Docker with BuildKit and Compose,
Node.js with npm, curl and a host with Chromium's operating-system dependencies.

```sh
./tooling/smoke-production.sh HEAD
```

The current checkout supplies the shell runner. The selected commit supplies the
Copier template and Chromium helper. When running against an older revision,
select one containing the helper and compatible deployment files.

The check generates both variants, builds the images, and tests fresh
deployments using disposable Compose projects, Docker-assigned loopback ports
and isolated volumes. It installs pinned Playwright into a temporary directory
and uses headless Chromium for direct navigation, reload and same-origin API
checks. It removes its containers, networks, volumes and application images.
Docker build cache and the Playwright browser cache can be reused by later runs.


## Supported scope and limits

Foundation targets local development and a single-host Docker Compose
deployment. The production reference binds to loopback. Operators provide
TLS, access controls, backups and credential rotation. The Tasks example is
unauthenticated and is for private demonstration use. Automated Copier
upgrades, shared CI/CD, Kubernetes and advanced verification tooling are
deferred. See the [release validation report](docs/release-validation-v0.1.0.md)
for the tested environment and evidence.
