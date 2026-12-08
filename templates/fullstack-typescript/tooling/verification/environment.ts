import {
  accessSync,
  constants,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Check, Diagnostic, Output, Verdict } from "./config.ts";

const exact = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
const passed: Verdict = { status: "passed", diagnostics: [] };
const pinnedToolchain = "Activate the pinned local toolchain and rerun Doctor.";
const frozenInstall =
  "Review the reported inconsistency, then run pnpm install --frozen-lockfile with the pinned toolchain.";

function diagnostic(
  prerequisite: string,
  ruleId: string,
  message: string,
  details: Omit<Diagnostic, "severity" | "prerequisite" | "ruleId" | "message">,
): Diagnostic {
  return { severity: "error", prerequisite, ruleId, message, ...details };
}

function verdict(diagnostics: Diagnostic[]): Verdict {
  return diagnostics.length ? { status: "error", diagnostics } : passed;
}

function read(path: string) {
  return readFileSync(path, "utf8");
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected an object");
  }
  return value as Record<string, unknown>;
}

function manifest(directory = ".") {
  return object(JSON.parse(read(join(directory, "package.json"))));
}

function version(value: unknown) {
  return typeof value === "string" && exact.test(value) ? value : undefined;
}

function capture(text: string, pattern: RegExp) {
  const values = [...text.matchAll(pattern)];
  return values.length === 1 ? values[0]?.[1] : undefined;
}

function toolchain(
  tool: "node" | "pnpm",
  observed: string | undefined,
): Verdict {
  const prerequisite = `env-${tool}`;
  const source =
    tool === "node"
      ? "package.json#engines.node"
      : "package.json#packageManager";
  const diagnostics: Diagnostic[] = [];
  let expected: string | undefined;
  try {
    const pkg = manifest();
    expected =
      tool === "node"
        ? version(object(pkg.engines).node)
        : typeof pkg.packageManager === "string"
          ? version(
              /^pnpm@([^+]+)(?:\+sha(?:224|256|384|512)\.[a-f0-9]+)?$/.exec(
                pkg.packageManager,
              )?.[1],
            )
          : undefined;
  } catch {
    // Invalid declarations are reported without printing their raw values.
  }
  if (!expected) {
    return verdict([
      diagnostic(
        prerequisite,
        "ENV-TOOLCHAIN-PIN",
        "An exact version pin is required.",
        {
          source,
          expected: "exact x.y.z version",
          observed: "missing or invalid",
          remediation:
            "Restore the exact pin through the project dependency lifecycle.",
        },
      ),
    ]);
  }
  if (observed !== expected) {
    diagnostics.push(
      diagnostic(
        prerequisite,
        tool === "node" ? "ENV-NODE-VERSION" : "ENV-PNPM-VERSION",
        `The ${tool} version is unavailable or incompatible.`,
        {
          source,
          expected,
          observed: observed ?? "unavailable or unrecognized",
          remediation: pinnedToolchain,
        },
      ),
    );
  }
  const sources: [string, () => string | undefined][] =
    tool === "node"
      ? [
          [".nvmrc", () => version(read(".nvmrc").trim().replace(/^v/, ""))],
          [
            "Dockerfile",
            () =>
              version(
                capture(
                  read("Dockerfile"),
                  /^FROM node:(\d+\.\d+\.\d+)(?:[-@ ][^\n]*)? AS node-runtime\s*$/gm,
                ),
              ),
          ],
        ]
      : [
          [
            "Dockerfile",
            () =>
              version(
                capture(
                  read("Dockerfile"),
                  /^RUN npm install --global --ignore-scripts pnpm@(\d+\.\d+\.\d+)[ \t]*$/gm,
                ),
              ),
          ],
        ];
  for (const [file, getVersion] of sources) {
    let declared: string | undefined;
    try {
      declared = getVersion();
    } catch {
      // The named declaration is missing or unreadable.
    }
    if (declared !== expected) {
      diagnostics.push(
        diagnostic(
          prerequisite,
          "ENV-TOOLCHAIN-PIN",
          `The ${tool} declarations disagree.`,
          {
            source: `${source}, ${file}`,
            expected,
            observed: declared ?? "missing or invalid",
            remediation:
              "Align the declarations through the project dependency lifecycle.",
          },
        ),
      );
    }
  }
  return verdict(diagnostics);
}

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
] as const;

const verificationTools: Readonly<Record<string, string>> = {
  "drizzle-kit": "drizzle-kit",
  orval: "orval",
  typescript: "tsc",
  vite: "vite",
  vitest: "vitest",
};

interface WorkspaceProject {
  directory: string;
  pkg: Record<string, unknown>;
  entry: Record<string, unknown>;
}

function workspaceProjects(
  rows: unknown[],
  discovered?: Map<string, WorkspaceProject>,
) {
  const entries = new Map<string, WorkspaceProject>();
  const names = new Set<string>();
  const root = resolve(".");
  for (const row of rows) {
    const entry = object(row);
    const { path, name } = entry;
    if (typeof path !== "string") throw new Error("Missing workspace path");
    const directory = relative(root, path) || ".";
    // Only canonical paths inside the project can contribute to the inventory.
    if (
      !/^(?:\.|[\w.-]+(?:\/[\w.-]+)*)$/.test(directory) ||
      directory.split("/").includes("..") ||
      path !== resolve(directory) ||
      realpathSync(path) !== path ||
      entries.has(path)
    ) {
      throw new Error("Invalid or duplicate workspace path");
    }
    const pkg = manifest(directory);
    if (pkg.name !== undefined) {
      if (typeof pkg.name !== "string" || !pkg.name || names.has(pkg.name)) {
        throw new Error("Invalid or duplicate workspace name");
      }
      names.add(pkg.name);
    }
    if (
      discovered &&
      (!discovered.has(path) ||
        discovered.get(path)?.pkg.name !== name ||
        pkg.name !== name)
    ) {
      throw new Error("Workspace listing disagrees with discovery");
    }
    entries.set(path, { directory, pkg, entry });
  }
  if (!entries.has(root) || (discovered && entries.size !== discovered.size)) {
    throw new Error("Incomplete workspace inventory");
  }
  return entries;
}

const ignoredWorkspaceDirectories = new Set([
  "node_modules",
  "bower_components",
]);

function discoverWorkspace(output: Output) {
  if (
    output.exitCode !== 0 ||
    output.truncated ||
    !statSync("pnpm-workspace.yaml").isFile()
  ) {
    throw new Error("Cannot read workspace configuration");
  }
  const patterns: unknown = JSON.parse(output.stdout);
  if (!Array.isArray(patterns))
    throw new Error("Expected explicit workspace package patterns");

  const paths = new Set([resolve(".")]);
  function visit(directory: string, parts: readonly string[], index: number) {
    const part = parts[index];
    if (part === undefined) {
      // Read the directory even if it has no manifest so an unreadable match
      // cannot silently disappear from the inventory.
      if (readdirSync(directory).includes("package.json")) paths.add(directory);
      return;
    }
    if (part === "**") visit(directory, parts, index + 1);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        ignoredWorkspaceDirectories.has(entry.name)
      )
        continue;
      if (part === "**" || part === "*" || part === entry.name) {
        visit(
          join(directory, entry.name),
          parts,
          part === "**" ? index : index + 1,
        );
      }
    }
  }

  for (const pattern of patterns as unknown[]) {
    if (typeof pattern !== "string")
      throw new Error("Invalid workspace pattern");
    const parts = pattern.split("/");
    if (
      parts.some((part) => !/^(?:[\w-][\w.-]*|\*{1,2})$/.test(part)) ||
      parts.filter((part) => part === "**").length > 1
    ) {
      throw new Error("Unsupported workspace pattern");
    }
    visit(resolve("."), parts, 0);
  }
  return workspaceProjects([...paths].map((path) => ({ path })));
}

function checkWorkspace(
  output: Output,
  installed: boolean,
  discovered: Map<string, WorkspaceProject> | undefined,
): Verdict {
  const problems: Diagnostic[] = [];
  const prerequisite = installed ? "env-dependencies" : "env-lockfile";
  const report = (
    message: string,
    source: string,
    expected?: string,
    observed?: string,
  ) =>
    problems.push(
      diagnostic(
        prerequisite,
        installed ? "ENV-DEPENDENCY-MISSING" : "ENV-LOCKFILE-MISMATCH",
        message,
        {
          source,
          remediation: frozenInstall,
          ...(expected && { expected }),
          ...(observed && { observed }),
        },
      ),
    );
  try {
    if (
      (!installed && !statSync("pnpm-lock.yaml").isFile()) ||
      output.exitCode !== 0 ||
      output.truncated
    ) {
      throw new Error("Cannot list workspace");
    }
    const projects: unknown = JSON.parse(output.stdout);
    if (!Array.isArray(projects) || !discovered)
      throw new Error("Missing workspace inventory");
    let inventory: Map<string, WorkspaceProject>;
    try {
      inventory = workspaceProjects(projects, discovered);
    } catch {
      return verdict([
        diagnostic(
          prerequisite,
          "ENV-WORKSPACE-ENUMERATION",
          "The pnpm listing disagrees with workspace discovery.",
          {
            source: "pnpm-workspace.yaml",
            expected:
              "exactly one entry per discovered workspace with its manifest name",
            remediation:
              "Check workspace patterns, manifest names and the pnpm listing.",
          },
        ),
      ]);
    }
    const workspacePaths = new Map(
      [...inventory].flatMap(([path, { pkg }]) =>
        typeof pkg.name === "string" ? [[pkg.name, path] as const] : [],
      ),
    );
    for (const [path, { directory, pkg, entry }] of inventory) {
      const source = join(directory, "package.json");
      for (const field of dependencyFields) {
        const declared = object(pkg[field] ?? {});
        const locked = object(entry[field] ?? {});
        for (const [name, specifier] of Object.entries(declared)) {
          if (
            !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(name) ||
            name.split("/").includes("..")
          ) {
            throw new Error("Invalid dependency name");
          }
          const target = object(locked[name] ?? {});
          const lockedVersion =
            typeof target.version === "string" ? target.version : "";
          const workspace =
            specifier === "workspace:*" && workspacePaths.get(name);
          if (!installed) {
            const matches = workspace
              ? lockedVersion === `link:${relative(path, workspace)}`
              : version(specifier) !== undefined && lockedVersion === specifier;
            if (!matches)
              report(
                `Lockfile entry differs for ${name}.`,
                source,
                version(specifier) ??
                  (workspace
                    ? "local workspace link"
                    : "exact pin or workspace:*"),
                version(lockedVersion) ??
                  "missing, unsupported or different link",
              );
          } else if (field !== "optionalDependencies") {
            try {
              const local = join(directory, "node_modules", name);
              if (
                workspace
                  ? realpathSync(local) !== workspace
                  : manifest(local).version !== specifier || !version(specifier)
              ) {
                throw new Error("Unexpected installed dependency");
              }
              const tool = Object.hasOwn(verificationTools, name)
                ? verificationTools[name]
                : undefined;
              if (tool)
                accessSync(
                  join(directory, "node_modules", ".bin", tool),
                  constants.X_OK,
                );
            } catch {
              report(
                `Required local dependency ${name} is missing, unreadable or has a different version.`,
                source,
                version(specifier) ??
                  (workspace ? "local workspace link" : undefined),
                "missing or inconsistent",
              );
            }
          }
        }
        if (
          !installed &&
          Object.keys(locked).some((name) => !Object.hasOwn(declared, name))
        ) {
          report(`The lockfile contains undeclared ${field}.`, source);
        }
      }
    }
  } catch {
    report(
      installed
        ? "Could not inspect local workspace dependencies."
        : "Could not verify the local workspace lockfile and importers.",
      installed ? "pnpm-workspace.yaml" : "pnpm-lock.yaml",
      installed
        ? "readable workspace manifests"
        : "readable lockfile and workspace manifests",
      "missing, invalid or unsupported",
    );
  }
  return verdict(problems);
}

function permissionVerdict(): Verdict {
  let directory = ".forge/verification/runs";
  try {
    while (true) {
      try {
        if (!statSync(directory).isDirectory())
          throw new Error("Not a directory");
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        directory = dirname(directory);
      }
    }
    accessSync(directory, constants.W_OK | constants.X_OK);
    return passed;
  } catch {
    return verdict([
      diagnostic(
        "env-permissions",
        "ENV-REPORT-PERMISSIONS",
        "Verification report directory is unavailable.",
        {
          source: ".forge/verification/runs",
          expected: "writable and accessible directory",
          remediation:
            "Restore write and search access to the report directory or its nearest existing parent.",
        },
      ),
    ]);
  }
}

function infrastructureFailure(
  id: string,
  ruleId: string,
  message: string,
  remediation: string,
) {
  return diagnostic(id, ruleId, message, { remediation });
}

const dockerMissing = infrastructureFailure(
  "env-docker",
  "ENV-DOCKER-UNAVAILABLE",
  "The Docker executable could not be launched.",
  "Make the local Docker CLI available on PATH.",
);
const daemonInaccessible = infrastructureFailure(
  "env-docker",
  "ENV-DOCKER-DAEMON",
  "The configured Docker daemon did not respond successfully.",
  "Check the selected Docker context, daemon state and your access to it.",
);
const composeMissing = infrastructureFailure(
  "env-compose",
  "ENV-COMPOSE-UNAVAILABLE",
  "Docker Compose could not be executed.",
  "Make the Docker CLI and its Compose plugin available locally.",
);
const biomeMissing = diagnostic(
  "env-biome",
  "ENV-DEPENDENCY-MISSING",
  "The project-local Biome executable is unavailable or incompatible.",
  {
    source: "package.json#devDependencies, node_modules/.bin/biome",
    remediation: frozenInstall,
  },
);

function postgresImages(source: string): string[] {
  const lines = source
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"));
  const start = lines.indexOf("services:");
  if (
    start < 0 ||
    lines.filter((line) => /^services:/.test(line)).length !== 1
  ) {
    throw new Error("Missing or ambiguous Compose services");
  }
  const services = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(" ")) break;
    services.push(line);
  }
  const definitions = services.filter((line) => /^ {2}\S/.test(line));
  const postgres = services.indexOf("  postgres:");
  if (
    postgres < 0 ||
    definitions.some((line) => !/^ {2}[\w-]+:[ \t]*$/.test(line)) ||
    definitions.filter((line) => line.trim() === "postgres:").length !== 1
  ) {
    throw new Error("Unsupported Compose service declaration");
  }
  const properties = [];
  for (const line of services.slice(postgres + 1)) {
    if (!line.startsWith("    ")) break;
    if (/^ {4}image:/.test(line)) properties.push(line);
  }
  const image = properties[0]?.match(/^ {4}image:[ \t]+(\S+)[ \t]*$/)?.[1];
  if (!image || properties.length !== 1)
    throw new Error("Missing or ambiguous Compose image");
  return [image];
}

function dockerfileImages(source: string): string[] {
  const stages = new Set<string>();
  const images: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    if (!/^\s*FROM\b/i.test(line)) continue;
    const [, base, alias] = /^FROM (\S+) AS ([\w-]+)[ \t]*$/.exec(line) ?? [];
    if (!base || !alias || stages.has(alias))
      throw new Error("Unsupported Dockerfile stage");
    if (!stages.has(base)) images.push(base);
    stages.add(alias);
  }
  return images;
}

function checkImages(
  output: Output,
  id: string,
  file: string,
  extract: (source: string) => string[],
): Verdict {
  const imagePattern = /^([a-z0-9./:_-]+)@((?:sha256:)[a-f0-9]{64})$/;
  try {
    const references = extract(read(file));
    if (
      !references.length ||
      references.some((ref) => !imagePattern.test(ref)) ||
      output.exitCode !== 0 ||
      output.truncated
    ) {
      throw new Error("Cannot verify images");
    }
    const imageDigests = new Set(output.stdout.trim().split("\n"));
    return verdict(
      references.flatMap((ref) => {
        const match = imagePattern.exec(ref);
        const repository = match?.[1]?.replace(/:[^/:]+$/, "");
        if (imageDigests.has(`${repository} ${match?.[2]}`)) return [];
        return [
          diagnostic(
            id,
            "ENV-IMAGE-MISSING",
            "The pinned image is absent from the configured Docker daemon.",
            {
              source: file,
              expected: ref,
              observed: "digest absent",
              remediation:
                "Provision the exact pinned image locally before rerunning verification.",
            },
          ),
        ];
      }),
    );
  } catch {
    return verdict([
      diagnostic(
        id,
        "ENV-IMAGE-UNVERIFIED",
        "Could not verify configured local image references.",
        {
          source: file,
          remediation:
            "Check the Docker daemon and restore the expected digest-pinned image declarations.",
        },
      ),
    ]);
  }
}

const listLockfile = [
  "pnpm",
  "list",
  "--recursive",
  "--depth",
  "0",
  "--lockfile-only",
  "--json",
] as const;
const images = [
  "docker",
  "image",
  "ls",
  "--digests",
  "--format",
  "{{.Repository}} {{.Digest}}",
] as const;

type EnvironmentProbe = Omit<
  Extract<Check, { command: readonly string[] }>,
  "environment" | "required" | "timeoutMs"
>;

function environmentCheck(check: EnvironmentProbe): Check {
  return { ...check, environment: true, required: true, timeoutMs: 10_000 };
}

const environmentChecks = (
  [
    {
      id: "env-node",
      profile: "fast",
      command: [process.execPath, "--version"],
      classify: () => toolchain("node", process.versions.node),
    },
    {
      id: "env-pnpm",
      profile: "fast",
      command: ["pnpm", "--version"],
      classify: (output) =>
        toolchain(
          "pnpm",
          output.exitCode === 0 && !output.truncated
            ? version(output.stdout.trim())
            : undefined,
        ),
      launchFailure: diagnostic(
        "env-pnpm",
        "ENV-PNPM-VERSION",
        "The pnpm executable could not be launched.",
        {
          source: "package.json#packageManager",
          observed: "unavailable",
          remediation: pinnedToolchain,
        },
      ),
    },
    {
      id: "env-biome",
      profile: "fast",
      command: ["./node_modules/.bin/biome", "--version"],
      classify: (output) => {
        try {
          const expected = version(
            object(manifest().devDependencies)["@biomejs/biome"],
          );
          const observed = version(
            /^Version: (.+)$/.exec(output.stdout.trim())?.[1],
          );
          if (
            output.exitCode === 0 &&
            !output.truncated &&
            expected &&
            expected === observed
          )
            return passed;
          return verdict([
            {
              ...biomeMissing,
              ...(expected && { expected }),
              observed: observed ?? "unrecognized",
            },
          ]);
        } catch {
          return verdict([biomeMissing]);
        }
      },
      launchFailure: biomeMissing,
    },
    {
      id: "env-permissions",
      profile: "fast",
      command: [process.execPath, "--version"],
      classify: permissionVerdict,
    },
    {
      id: "env-docker",
      profile: "standard",
      command: ["docker", "version", "--format", "{{.Server.Version}}"],
      classify: (output) =>
        output.exitCode === 0 &&
        !output.truncated &&
        /^\d+\.\d+\.\d+[\w.+-]*$/.test(output.stdout.trim())
          ? passed
          : verdict([daemonInaccessible]),
      launchFailure: dockerMissing,
    },
    {
      id: "env-postgres-image",
      profile: "standard",
      dependencies: ["env-docker"],
      command: images,
      classify: (output) =>
        checkImages(
          output,
          "env-postgres-image",
          "compose.yaml",
          postgresImages,
        ),
    },
    {
      id: "env-compose",
      profile: "standard",
      command: ["docker", "compose", "version", "--short"],
      classify: (output) =>
        output.exitCode === 0 &&
        !output.truncated &&
        /^v?\d+\.\d+\.\d+[\w.+-]*$/.test(output.stdout.trim())
          ? passed
          : verdict([composeMissing]),
      launchFailure: composeMissing,
    },
    {
      id: "env-production-images",
      profile: "full",
      dependencies: ["env-docker"],
      command: images,
      classify: (output) =>
        checkImages(
          output,
          "env-production-images",
          "Dockerfile",
          dockerfileImages,
        ),
    },
  ] satisfies EnvironmentProbe[]
).map(environmentCheck);

export function createEnvironmentChecks(): Check[] {
  let discovered: Map<string, WorkspaceProject> | undefined;
  const workspaceChecks: EnvironmentProbe[] = [
    {
      id: "env-workspaces",
      profile: "fast",
      dependencies: ["env-pnpm"],
      command: ["pnpm", "config", "get", "packages", "--json"],
      classify: (output) => {
        try {
          discovered = discoverWorkspace(output);
          return passed;
        } catch {
          return verdict([
            diagnostic(
              "env-workspaces",
              "ENV-WORKSPACE-ENUMERATION",
              "Could not establish the workspace inventory.",
              {
                source: "pnpm-workspace.yaml",
                remediation:
                  "Check the supported pnpm workspace patterns and make sure project manifests are readable and uniquely named.",
              },
            ),
          ]);
        }
      },
    },
    {
      id: "env-lockfile",
      profile: "fast",
      dependencies: ["env-workspaces"],
      command: listLockfile,
      classify: (output) => checkWorkspace(output, false, discovered),
    },
    {
      id: "env-dependencies",
      profile: "fast",
      dependencies: ["env-workspaces"],
      command: ["pnpm", "list", "--recursive", "--depth", "-1", "--json"],
      classify: (output) => checkWorkspace(output, true, discovered),
    },
  ];
  return [...environmentChecks, ...workspaceChecks.map(environmentCheck)];
}
