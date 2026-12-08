import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  writeFile,
} from "node:fs/promises";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { artifactRoots, type ContractIssue } from "./contract-result.ts";

const requiredArtifacts = artifactRoots.flatMap((root) =>
  ["openapi.json", "client.ts"].map((file) => `${root}/${file}`),
);
const excluded = new Set([
  ".git",
  ".forge",
  ".npmrc",
  ".cache",
  ".pnpm-store",
  ".turbo",
  "coverage",
  "dist",
  "build",
  "test-results",
  "playwright-report",
  "pgdata",
  "postgres-data",
]);

interface File {
  bytes: Buffer;
  stamp: string;
  mode: number;
}
type Inventory = Map<string, File>;

function stamp(stat: Awaited<ReturnType<typeof lstat>>) {
  return [
    stat.dev,
    stat.ino,
    stat.size,
    stat.mode,
    stat.mtimeMs,
    stat.ctimeMs,
  ].join(":");
}

async function inventory(root: string, artifacts: boolean) {
  const files: Inventory = new Map();
  const dependencies: string[] = [];
  async function visit(path: string) {
    if (!artifacts && path) {
      const name = path.split("/").at(-1) ?? "";
      if (name === "node_modules") {
        dependencies.push(path);
        return;
      }
      if (
        artifactRoots.some((root) => root === path) ||
        excluded.has(name) ||
        name === ".env" ||
        (name.startsWith(".env.") && !name.endsWith(".example")) ||
        name.endsWith(".tsbuildinfo")
      )
        return;
    }
    const absolute = join(root, path);
    const before = await lstat(absolute);
    if (before.isDirectory()) {
      for (const name of (await readdir(absolute)).sort()) {
        await visit(path ? `${path}/${name}` : name);
      }
    } else if (before.isFile()) {
      const bytes = await readFile(absolute);
      if (stamp(before) !== stamp(await lstat(absolute))) throw new Error();
      files.set(path, {
        bytes,
        stamp: stamp(before),
        mode: before.mode & 0o777,
      });
    } else {
      throw new Error();
    }
  }

  if (artifacts) {
    for (const path of artifactRoots) {
      // Check each ancestor, including the output root, before walking files.
      let current = root;
      let missing = false;
      for (const part of path.split("/")) {
        current = join(current, part);
        const entry = await lstat(current).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          },
        );
        if (!entry) {
          missing = true;
          break;
        }
        if (!entry.isDirectory()) throw new Error();
      }
      if (!missing) await visit(path);
    }
  } else {
    await visit("");
  }
  return { files, dependencies };
}

function differences(
  expected: Inventory,
  actual: Inventory,
  compareStamps = false,
): ContractIssue[] {
  const issues: ContractIssue[] = [];
  for (const [file, value] of expected) {
    const other = actual.get(file);
    if (!other) issues.push({ ruleId: "CONTRACT-MISSING", file });
    else if (
      !value.bytes.equals(other.bytes) ||
      (compareStamps && value.stamp !== other.stamp)
    ) {
      issues.push({ ruleId: "CONTRACT-DRIFT", file });
    }
  }
  for (const file of actual.keys()) {
    if (!expected.has(file)) issues.push({ ruleId: "CONTRACT-EXTRA", file });
  }
  return issues;
}

function inside(root: string, path: string) {
  const suffix = relative(root, path);
  return (
    suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
  );
}

async function prepareDependencies(
  source: string,
  target: string,
  dependencies: string[],
) {
  if (!dependencies.includes("node_modules")) throw new Error();
  const links: string[] = [];
  for (const path of dependencies) {
    if (!(await lstat(join(source, path))).isDirectory()) throw new Error();
    await cp(join(source, path), join(target, path), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (from, to) => {
        const entry = await lstat(from);
        if (entry.isSymbolicLink()) {
          const link = await readlink(from);
          if (isAbsolute(link) || !inside(target, resolve(dirname(to), link)))
            throw new Error();
          links.push(to);
        } else if (!entry.isFile() && !entry.isDirectory()) {
          throw new Error();
        }
        return true;
      },
    });
  }
  for (const link of links) {
    if (!inside(target, await realpath(link))) throw new Error();
  }
}

async function generate(project: string, source: string) {
  const local = join(project, ".forge-contract-runtime");
  await mkdir(local);
  const path = [
    dirname(process.execPath),
    ...(process.env.PATH ?? "")
      .split(delimiter)
      .filter((entry) => isAbsolute(entry) && !inside(source, entry)),
  ].join(delimiter);
  const env = {
    PATH: path,
    HOME: local,
    TMPDIR: local,
    XDG_CACHE_HOME: local,
    XDG_CONFIG_HOME: local,
    XDG_DATA_HOME: local,
    CI: "true",
    TZ: "UTC",
    LANG: "C",
    COREPACK_ENABLE_NETWORK: "0",
    COREPACK_ENABLE_AUTO_PIN: "0",
    PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: "false",
    PNPM_CONFIG_PM_ON_FAIL: "ignore",
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
    PNPM_CONFIG_OFFLINE: "true",
    npm_config_offline: "true",
  };
  await new Promise<void>((done, fail) => {
    // Stay in the runner's process group so it can stop the whole pipeline.
    const child = spawn("pnpm", ["run", "contracts:generate"], {
      cwd: project,
      env,
      stdio: "ignore",
    });
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done() : fail(new Error())));
  });
  const { files } = await inventory(project, true);
  if (requiredArtifacts.some((path) => !files.has(path))) throw new Error();
  return files;
}

async function verify(
  scratch: string,
  timings: Record<string, number>,
): Promise<ContractIssue[]> {
  const source = await realpath(process.cwd());
  const started = performance.now();
  let ruleId: ContractIssue["ruleId"] = "CONTRACT-SNAPSHOT-ERROR";
  try {
    if (inside(source, await realpath(scratch))) throw new Error();
    const baseline = await inventory(source, false);
    const original = (await inventory(source, true)).files;
    const projects = ["a", "b"].map((name) => join(scratch, name));
    for (const project of projects) {
      await mkdir(project);
      for (const [file, { bytes, mode }] of baseline.files) {
        const destination = join(project, file);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, bytes, { mode, flag: "wx" });
      }
    }
    async function unchanged() {
      const final = await inventory(source, false);
      const artifacts = await inventory(source, true);
      return (
        baseline.dependencies.join("\0") === final.dependencies.join("\0") &&
        !differences(baseline.files, final.files, true).length &&
        !differences(original, artifacts.files, true).length
      );
    }
    ruleId = "CONTRACT-SOURCE-CHANGED";
    if (!(await unchanged())) throw new Error();
    timings.snapshotMs = Math.round(performance.now() - started);
    let elapsed = performance.now();
    ruleId = "CONTRACT-GENERATION-ERROR";
    for (const project of projects) {
      await prepareDependencies(source, project, baseline.dependencies);
    }
    timings.dependenciesMs = Math.round(performance.now() - elapsed);
    elapsed = performance.now();
    const first = await generate(projects[0], source);
    timings.firstMs = Math.round(performance.now() - elapsed);
    elapsed = performance.now();
    const second = await generate(projects[1], source);
    timings.secondMs = Math.round(performance.now() - elapsed);
    elapsed = performance.now();
    const inconsistent = differences(first, second);
    const issues = inconsistent.length
      ? inconsistent.map(
          ({ file }): ContractIssue => ({
            ruleId: "CONTRACT-NONDETERMINISTIC",
            file,
          }),
        )
      : differences(first, original);
    timings.comparisonMs = Math.round(performance.now() - elapsed);
    ruleId = "CONTRACT-SOURCE-CHANGED";
    if (!(await unchanged())) throw new Error();
    return issues;
  } catch {
    return [{ ruleId }];
  }
}

// Private protocol. The runner owns and cleans the supplied directory.
if (import.meta.main) {
  const timings = {};
  const issues = await verify(process.argv[2], timings);
  console.log(JSON.stringify({ schemaVersion: 1, issues, timings }));
  process.exitCode =
    issues.length === 0
      ? 0
      : issues.some(
            ({ ruleId }) =>
              ruleId.endsWith("-ERROR") || ruleId === "CONTRACT-SOURCE-CHANGED",
          )
        ? 2
        : 1;
}
