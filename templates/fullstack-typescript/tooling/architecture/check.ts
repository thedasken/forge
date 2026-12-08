import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  type ArchitectureException,
  applyExceptions,
  validateExceptions,
} from "./exceptions.ts";
import {
  AnalysisFailure,
  analyze,
  type Issue,
  inspectParser,
  type ParserEvidence,
  validateGraph,
} from "./graph.ts";
import { classify, workspaceOf } from "./layout.ts";
import {
  dynamicRemediation,
  evaluate,
  type Manifest,
  type Violation,
} from "./rules.ts";
import { inventory, type SourceScan, scanFile } from "./scan.ts";

export const maxReported = 200;

export interface ArchitectureResult {
  schemaVersion: 1;
  status: "passed" | "failed" | "error";
  violations: Violation[];
  omitted: number;
  issues: Issue[];
  warnings: { ruleId: string; file: string; line: number; message: string }[];
  applied: {
    ruleId: string;
    from: string;
    to: string;
    reason: string;
    reference: string;
  }[];
  stale: ArchitectureException[];
  stats: {
    files: number;
    modules: number;
    edges: number;
    parser?: ParserEvidence;
    timingsMs: Record<string, number>;
  };
}

function manifestOf(root: string, workspace: string): Manifest {
  const manifest = JSON.parse(
    readFileSync(join(root, workspace, "package.json"), "utf8"),
  ) as Record<string, Record<string, string> | string | undefined>;
  const names = (...fields: string[]) =>
    new Set(
      fields.flatMap((field) => {
        const value = manifest[field];
        return typeof value === "object" ? Object.keys(value) : [];
      }),
    );
  return {
    name: typeof manifest.name === "string" ? manifest.name : workspace,
    runtime: names("dependencies", "optionalDependencies", "peerDependencies"),
    development: names("devDependencies"),
  };
}

function aliasesOf(root: string, workspace: string) {
  const path = join(root, workspace, "tsconfig.json");
  if (!existsSync(path)) return {};
  const config = ts.readConfigFile(path, ts.sys.readFile);
  if (config.error) throw new Error("Unreadable tsconfig.json");
  return (
    ts.parseJsonConfigFileContent(config.config, ts.sys, join(root, workspace))
      .options.paths ?? {}
  );
}

/** Verifies the architecture of the worktree rooted at `root`. */
export async function verifyArchitecture(
  root: string,
  registry: unknown,
): Promise<ArchitectureResult> {
  const timings: Record<string, number> = {};
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timings[name] = Math.round(now - mark);
    mark = now;
  };
  const result: ArchitectureResult = {
    schemaVersion: 1,
    status: "error",
    violations: [],
    omitted: 0,
    issues: [],
    warnings: [],
    applied: [],
    stale: [],
    stats: { files: 0, modules: 0, edges: 0, timingsMs: timings },
  };
  const fail = (issue: Issue) => {
    result.issues.push(issue);
    return result;
  };

  const { valid: exceptions, errors } = validateExceptions(registry, root);
  if (errors.length > 0) {
    for (const message of errors)
      result.issues.push({ ruleId: "ARCH-EXCEPTION-INVALID", message });
    return result;
  }

  try {
    const files = inventory(root);
    lap("inventory");
    const scans = new Map<string, SourceScan>();
    for (const file of files) scans.set(file, scanFile(root, file));
    lap("syntax");
    result.stats.files = files.length;
    result.stats.parser = inspectParser();

    const workspaces = [
      ...new Set(files.map((file) => workspaceOf(file) as string)),
    ];
    const manifests = new Map(
      workspaces.map((workspace) => [workspace, manifestOf(root, workspace)]),
    );
    const aliases = new Map(
      workspaces.map((workspace) => [workspace, aliasesOf(root, workspace)]),
    );
    const runs = await analyze(root, files, (workspace) =>
      existsSync(join(root, workspace, "tsconfig.json"))
        ? `${workspace}/tsconfig.json`
        : undefined,
    );
    lap("extraction");
    const graph = validateGraph(files, scans, runs);
    lap("validation");
    result.stats.modules = graph.modules.size;
    result.stats.edges = [...graph.modules.values()].reduce(
      (total, module) => total + module.dependencies.length,
      0,
    );
    if (graph.issues.length > 0) {
      result.issues.push(...graph.issues);
      return result;
    }

    const outcome = evaluate({
      root,
      owners: new Map(files.map((file) => [file, classify(file)])),
      graph,
      scans,
      manifests,
      aliases,
    });
    lap("rules");
    result.issues.push(...outcome.issues);
    // Unanalyzable dynamic dependencies are unverified edges: incomplete
    // analysis unless this exact expression is approved in the registry.
    const dynamic: Violation[] = [];
    for (const [file, scan] of scans)
      for (const finding of scan.dynamicUnresolved) {
        const shown =
          finding.expression.length > 100
            ? `${finding.expression.slice(0, 100)}...`
            : finding.expression;
        dynamic.push({
          ruleId: "ARCH-DYNAMIC",
          from: file,
          to: finding.identity,
          line: finding.line,
          message: `${finding.form === "import" ? "import()" : "require()"} with a non-literal argument (${shown || "no argument"}) cannot be analysed.`,
          remediation: dynamicRemediation,
        });
      }

    const { remaining, applied, unused } = applyExceptions(
      [...outcome.violations, ...dynamic],
      exceptions,
    );
    result.applied = applied.map(({ exception }) => ({ ...exception }));
    for (const { violation } of applied)
      if (violation.ruleId === "ARCH-DYNAMIC")
        result.warnings.push({
          ruleId: "ARCH-DYNAMIC-UNSUPPORTED",
          file: violation.from,
          line: violation.line as number,
          message: `Approved dynamic dependency stays unanalysed: ${violation.message} (${violation.to})`,
        });
    for (const violation of remaining)
      if (violation.ruleId === "ARCH-DYNAMIC")
        result.issues.push({
          ruleId: "ARCH-DYNAMIC-UNANALYZED",
          file: violation.from,
          message: `${violation.message} Line ${violation.line}; approval identity ${violation.to}.`,
        });
    const blocking = remaining.filter(
      (violation) => violation.ruleId !== "ARCH-DYNAMIC",
    );
    if (result.issues.length === 0) result.stale = unused;
    result.omitted = Math.max(0, blocking.length - maxReported);
    result.violations = blocking.slice(0, maxReported);
    result.status =
      result.issues.length > 0
        ? "error"
        : blocking.length > 0 || result.stale.length > 0
          ? "failed"
          : "passed";
    return result;
  } catch (error) {
    if (error instanceof AnalysisFailure) return fail(error.issue);
    return fail({
      ruleId: "ARCH-ANALYSIS-ERROR",
      message: "Architecture analysis failed unexpectedly.",
    });
  }
}

if (import.meta.main) {
  const { exceptions } = await import("./exception-registry.ts");
  const result = await verifyArchitecture(process.cwd(), exceptions);
  console.log(JSON.stringify(result));
  process.exitCode =
    result.status === "passed" ? 0 : result.status === "failed" ? 1 : 2;
}
