import { spawn } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  type FSWatcher,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  watch,
} from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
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

function excludedSourceName(name: string) {
  return (
    name === "node_modules" ||
    excluded.has(name) ||
    name === ".env" ||
    (name.startsWith(".env.") && !name.endsWith(".example")) ||
    name.endsWith(".tsbuildinfo")
  );
}

async function inventory(
  root: string,
  artifacts: boolean,
  onDirectory?: (path: string, artifacts: boolean) => void,
) {
  const files: Inventory = new Map();
  const dependencies: string[] = [];
  const directories: string[] = [];
  async function visit(path: string) {
    if (!artifacts && path) {
      const name = path.split("/").at(-1) ?? "";
      if (name === "node_modules") dependencies.push(path);
      if (
        excludedSourceName(name) ||
        artifactRoots.some((root) => root === path)
      )
        return;
    }
    const absolute = join(root, path);
    const before = await lstat(absolute);
    if (before.isDirectory()) {
      if (path) directories.push(path);
      onDirectory?.(path, artifacts);
      for (const name of (await readdir(absolute)).sort()) {
        await visit(path ? `${path}/${name}` : name);
      }
    } else if (before.isFile()) {
      const handle = await open(
        absolute,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      let bytes: Buffer;
      try {
        if (stamp(before) !== stamp(await handle.stat())) throw new Error();
        bytes = await handle.readFile();
        if (stamp(before) !== stamp(await lstat(absolute))) throw new Error();
      } finally {
        await handle.close();
      }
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
  return { files, directories, dependencies };
}

function differences(
  expected: Inventory,
  actual: Inventory,
  compareStamps = false,
): (ContractIssue & { file: string })[] {
  const issues: (ContractIssue & { file: string })[] = [];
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

function prepareDependencies(
  source: string,
  target: string,
  dependencies: string[],
) {
  if (!dependencies.includes("node_modules")) throw new Error();
  const links: string[] = [];
  function copyDirectory(from: string, to: string, mode: number) {
    mkdirSync(to);
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const input = join(from, entry.name);
      const output = join(to, entry.name);
      if (entry.isDirectory()) {
        copyDirectory(input, output, lstatSync(input).mode);
      } else if (entry.isFile()) {
        // Fall back to an independent file copy when reflinks are unavailable.
        copyFileSync(input, output, constants.COPYFILE_FICLONE);
      } else if (entry.isSymbolicLink()) {
        const link = readlinkSync(input);
        if (isAbsolute(link) || !inside(target, resolve(dirname(output), link)))
          throw new Error();
        symlinkSync(link, output);
        links.push(output);
      } else throw new Error();
    }
    // Preserve directory permissions after populating its private copy.
    chmodSync(to, mode);
  }
  for (const path of dependencies) {
    const from = join(source, path);
    const entry = lstatSync(from);
    if (!entry.isDirectory()) throw new Error();
    copyDirectory(from, join(target, path), entry.mode);
  }
  for (const link of links) {
    if (!inside(target, realpathSync(link))) throw new Error();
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
    // Keep HTTP clients in the Node-based generators offline. Native tools
    // such as esbuild and the installed Orval parser still run normally.
    NODE_OPTIONS:
      "--permission --allow-fs-read=* --allow-fs-write=* --allow-child-process --allow-worker --allow-addons",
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
  return (await inventory(project, true)).files;
}

async function verify(
  scratch: string | undefined,
  timings: Record<string, number>,
): Promise<ContractIssue[]> {
  const started = performance.now();
  let ruleId: ContractIssue["ruleId"] = "CONTRACT-SNAPSHOT-ERROR";
  const watchers: FSWatcher[] = [];
  let changed = false;
  try {
    const source = await realpath(process.cwd());
    if (!scratch || inside(source, await realpath(scratch))) throw new Error();
    function observe(path: string, artifacts: boolean) {
      const watcher = watch(
        join(source, path),
        { persistent: false },
        (_event, name) => {
          if (artifacts || name === null || !excludedSourceName(name))
            changed = true;
        },
      );
      watchers.push(watcher);
      watcher.on("error", () => {
        changed = true;
      });
    }
    const baseline = await inventory(source, false, observe);
    const original = (await inventory(source, true, observe)).files;
    const projects = [join(scratch, "a"), join(scratch, "b")] as const;
    for (const project of projects) {
      await mkdir(project);
      for (const directory of baseline.directories) {
        await mkdir(join(project, directory));
      }
      for (const [file, { bytes, mode }] of baseline.files) {
        await writeFile(join(project, file), bytes, { mode, flag: "wx" });
      }
    }
    async function unchanged() {
      const final = await inventory(source, false);
      const artifacts = await inventory(source, true);
      return (
        !changed &&
        baseline.dependencies.join("\0") === final.dependencies.join("\0") &&
        baseline.directories.join("\0") === final.directories.join("\0") &&
        !differences(baseline.files, final.files, true).length &&
        !differences(original, artifacts.files, true).length
      );
    }
    ruleId = "CONTRACT-SOURCE-CHANGED";
    if (!(await unchanged())) throw new Error();
    timings.snapshotMs = Math.round(performance.now() - started);
    ruleId = "CONTRACT-GENERATION-ERROR";
    let dependencyTime = 0;
    async function runGeneration(project: string, phase: string) {
      let started = performance.now();
      prepareDependencies(source, project, baseline.dependencies);
      dependencyTime += performance.now() - started;
      timings.dependenciesMs = Math.round(dependencyTime);
      started = performance.now();
      const generated = await generate(project, source).catch(() => undefined);
      timings[phase] = Math.round(performance.now() - started);
      return generated;
    }
    const first = await runGeneration(projects[0], "firstMs");
    // Reclaim the first dependency tree before copying the second. The
    // runner removes the remaining tree after the worker leaves its group.
    ruleId = "CONTRACT-CLEANUP-ERROR";
    const reclaimStarted = performance.now();
    await rm(projects[0], { recursive: true, force: true });
    timings.reclaimMs = Math.round(performance.now() - reclaimStarted);
    ruleId = "CONTRACT-GENERATION-ERROR";
    const second = await runGeneration(projects[1], "secondMs");
    const elapsed = performance.now();
    if (!first || !second) throw new Error();
    const inconsistent = differences(first, second);
    if (
      !inconsistent.length &&
      requiredArtifacts.some((path) => !first.has(path))
    ) {
      throw new Error();
    }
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
    return [{ ruleId: changed ? "CONTRACT-SOURCE-CHANGED" : ruleId }];
  } finally {
    for (const watcher of watchers) watcher.close();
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
