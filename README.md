# Forge — Foundation

Forge generates independent fullstack TypeScript applications. The default
foundation includes Fastify, PostgreSQL, React and the generated health
client. You can also include a Tasks CRUD example.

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

Use a commit SHA or a release tag that contains this template. The examples
use a local Forge checkout. You can replace `$PWD` with
`https://github.com/thedasken/forge.git` and supply a revision available on the
remote. Run the commands from the Forge checkout and choose a destination
outside it.

```sh
revision=$(git rev-parse HEAD)
copier copy --vcs-ref "$revision" "$PWD" ../my-app
```

Copier asks for `project_name` and `include_example`. Use 1–48 lowercase
ASCII letters, digits and single hyphens for the name. Start with a letter
and end with a letter or digit. The example defaults to false.

For non-interactive generation, pass the name using `--data` and accept
defaults with `--defaults`. Set `include_example=true` to include Tasks.

```sh
copier copy --vcs-ref "$revision" --defaults \
  --data project_name=my-app "$PWD" ../my-app

copier copy --vcs-ref "$revision" --defaults \
  --data project_name=my-tasks --data include_example=true "$PWD" ../my-tasks
```

Each output has its own README for initializing Git, installing dependencies,
starting PostgreSQL, applying migrations, running the API and frontend, and
running the workspace checks. Commit the generated `.copier-answers.yml` to
retain the recorded template origin, revision and answers.

## Maintain the template

Read [SPEC.md](SPEC.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[CONVENTIONS.md](CONVENTIONS.md), and the [ticket backlog](tickets/README.md).
The application source lives under `templates/fullstack-typescript`.

Run the generation smoke check with Copier 9.19.1, Node.js 26.14.0, pnpm
12.26.0 and Docker Compose available. It generates both variants from the
selected committed revision into fresh temporary directories, initializes
independent Git repositories, and runs the application checks.

```sh
./tooling/smoke-template.sh HEAD
```

After updating route schemas, generate each variant into a temporary project
and run its `pnpm contracts:generate`. Copy the resulting
`packages/client/generated/{client.ts,openapi.json}` files back to the
corresponding conditional filenames in the template. The fixture artifacts
in `packages/client/test/generated` are shared. After changing workspace
manifests, regenerate the shared lockfile from a generated application with
the pinned pnpm version and copy it back to the template. The smoke check
validates that the committed artifacts match both variants.
