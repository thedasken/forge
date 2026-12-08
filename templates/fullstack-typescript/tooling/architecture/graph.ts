import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cruise } from "dependency-cruiser";
import ts from "typescript";
import { sourceExtensions, workspaceOf } from "./layout.ts";
import type { SourceScan } from "./scan.ts";

/** Analyzer pairing validated by Forge: dependency-cruiser supports TypeScript 6. */
export const supportedParserMajor = 6;

export type IssueRule =
  | "ARCH-GRAPH-INCOMPLETE"
  | "ARCH-PARSER-INCOMPATIBLE"
  | "ARCH-ANALYSIS-ERROR"
  | "ARCH-RESOLUTION-ERROR"
  | "ARCH-DYNAMIC-UNANALYZED"
  | "ARCH-EXCEPTION-INVALID";

export interface Issue {
  ruleId: IssueRule;
  message: string;
  file?: string;
}

export interface GraphDependency {
  specifier: string;
  resolved: string | undefined;
  couldNotResolve: boolean;
  coreModule: boolean;
  typeOnly: boolean;
  dynamic: boolean;
  types: string[];
}

export interface GraphModule {
  source: string;
  /** Placeholder the analyzer adds for an import it could not resolve. */
  unresolved: boolean;
  dependencies: GraphDependency[];
}

export interface RunResult {
  workspace: string;
  modules: unknown;
  summary: unknown;
  warnings: string[];
}

export interface ParserEvidence {
  dependencyCruiser: string;
  analyzerTypescript: string;
  scanTypescript: string;
}

export class AnalysisFailure extends Error {
  issue: Issue;
  constructor(issue: Issue) {
    super(issue.message);
    this.issue = issue;
  }
}

function fail(ruleId: IssueRule, message: string, file?: string): never {
  throw new AnalysisFailure({ ruleId, message, ...(file && { file }) });
}

/**
 * Resolves the TypeScript package exactly as dependency-cruiser does at
 * runtime (from its own installed location), not from the declared versions.
 */
export function inspectParser(): ParserEvidence {
  let directory: string;
  try {
    directory = dirname(
      fileURLToPath(import.meta.resolve("dependency-cruiser")),
    );
    while (
      !existsSync(join(directory, "package.json")) ||
      JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).name !==
        "dependency-cruiser"
    )
      directory = dirname(directory);
  } catch {
    return fail(
      "ARCH-PARSER-INCOMPATIBLE",
      "dependency-cruiser is not installed for the architecture tooling workspace.",
    );
  }
  const dependencyCruiser = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  ).version as string;
  let analyzer: string;
  try {
    analyzer = createRequire(join(realpathSync(directory), "package.json"))(
      "typescript",
    ).version;
  } catch {
    return fail(
      "ARCH-PARSER-INCOMPATIBLE",
      "dependency-cruiser cannot resolve a TypeScript parser.",
    );
  }
  const evidence = {
    dependencyCruiser,
    analyzerTypescript: analyzer,
    scanTypescript: ts.version,
  };
  if (
    Number(analyzer.split(".")[0]) !== supportedParserMajor ||
    analyzer !== ts.version
  ) {
    return fail(
      "ARCH-PARSER-INCOMPATIBLE",
      `dependency-cruiser resolves TypeScript ${analyzer} (syntax scan uses ${ts.version}); TypeScript ${supportedParserMajor}.x is required for both.`,
    );
  }
  return evidence;
}

const dependencyShape = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Strictly validates and normalizes raw dependency-cruiser modules. */
export function normalizeModules(raw: unknown): GraphModule[] {
  const malformed = () =>
    fail("ARCH-ANALYSIS-ERROR", "Analyzer output is malformed or truncated.");
  if (!Array.isArray(raw)) return malformed();
  return raw.map((module) => {
    if (
      !dependencyShape(module) ||
      typeof module.source !== "string" ||
      !Array.isArray(module.dependencies)
    )
      return malformed();
    return {
      source: module.source,
      unresolved: module.couldNotResolve === true,
      dependencies: module.dependencies.map((dependency: unknown) => {
        if (
          !dependencyShape(dependency) ||
          typeof dependency.module !== "string" ||
          typeof dependency.couldNotResolve !== "boolean" ||
          typeof dependency.coreModule !== "boolean" ||
          !Array.isArray(dependency.dependencyTypes) ||
          (dependency.resolved !== undefined &&
            typeof dependency.resolved !== "string")
        )
          return malformed();
        const types = dependency.dependencyTypes as string[];
        return {
          specifier: dependency.module,
          resolved: dependency.resolved as string | undefined,
          couldNotResolve: dependency.couldNotResolve,
          coreModule: dependency.coreModule,
          typeOnly: types.includes("type-only"),
          dynamic: dependency.dynamic === true,
          types,
        };
      }),
    };
  });
}

const safePath = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !/^[a-zA-Z]:/.test(path) &&
  path.split("/").every((part) => part !== ".." && part !== "." && part !== "");

export interface Graph {
  modules: Map<string, GraphModule>;
  /** First-party TypeScript sources reached by imports but outside the layout. */
  outside: string[];
  cycles: string[][];
  issues: Issue[];
}

/**
 * Validates the analyzer verdict before any architecture rule is evaluated.
 * An empty or partial graph, an omitted import edge or an analyzer warning
 * makes the verification incomplete, never successful.
 */
export function validateGraph(
  files: readonly string[],
  scans: ReadonlyMap<string, SourceScan>,
  runs: readonly RunResult[],
): Graph {
  const issues: Issue[] = [];
  const modules = new Map<string, GraphModule>();
  const outside = new Set<string>();
  const cycles = new Map<string, string[]>();
  const expected = new Set(files);

  for (const run of runs) {
    for (const warning of run.warnings)
      issues.push({
        ruleId: "ARCH-GRAPH-INCOMPLETE",
        message: `Analyzer warning for ${run.workspace}: ${warning}`,
      });
    const summary = run.summary as Record<string, unknown> | undefined;
    let normalized: GraphModule[];
    try {
      normalized = normalizeModules(run.modules);
    } catch (error) {
      if (error instanceof AnalysisFailure) {
        issues.push(error.issue);
        continue;
      }
      throw error;
    }
    const violations = summary?.violations;
    if (
      !summary ||
      !Array.isArray(violations) ||
      typeof summary.totalCruised !== "number" ||
      summary.totalCruised !== normalized.length ||
      (summary.error as number) +
        (summary.warn as number) +
        (summary.info as number) !==
        violations.filter(
          (violation) =>
            (violation as { rule?: { severity?: string } }).rule?.severity !==
            "ignore",
        ).length
    )
      issues.push({
        ruleId: "ARCH-ANALYSIS-ERROR",
        message: `Analyzer summary for ${run.workspace} is inconsistent with its reported modules and violations.`,
      });
    for (const violation of Array.isArray(violations) ? violations : []) {
      const cycle = (violation as { cycle?: { name?: string }[] }).cycle;
      if (
        (violation as { rule?: { name?: string } }).rule?.name !== "ARCH-01" ||
        !Array.isArray(cycle) ||
        cycle.some((step) => typeof step?.name !== "string")
      ) {
        issues.push({
          ruleId: "ARCH-ANALYSIS-ERROR",
          message: "Analyzer reported an unrecognized violation.",
        });
        continue;
      }
      const names = cycle.map((step) => step.name as string);
      const start = names.indexOf([...names].sort()[0] as string);
      const rotated = [...names.slice(start), ...names.slice(0, start)];
      cycles.set(rotated.join(">"), rotated);
    }

    for (const module of normalized) {
      if (module.unresolved) continue;
      if (!safePath(module.source)) {
        issues.push({
          ruleId: "ARCH-GRAPH-INCOMPLETE",
          message: "Analyzer reported a module path outside the project.",
        });
        continue;
      }
      for (const dependency of module.dependencies) {
        if (
          dependency.resolved !== undefined &&
          !dependency.coreModule &&
          !dependency.couldNotResolve &&
          !safePath(dependency.resolved)
        )
          issues.push({
            ruleId: "ARCH-GRAPH-INCOMPLETE",
            message: "Analyzer reported a dependency path outside the project.",
            file: module.source,
          });
      }
      if (
        workspaceOf(module.source) === run.workspace &&
        expected.has(module.source)
      ) {
        if (modules.has(module.source))
          issues.push({
            ruleId: "ARCH-GRAPH-INCOMPLETE",
            message: "The graph contains the file more than once.",
            file: module.source,
          });
        modules.set(module.source, module);
      } else if (
        !expected.has(module.source) &&
        !module.source.includes("node_modules/") &&
        sourceExtensions.some((extension) => module.source.endsWith(extension))
      ) {
        outside.add(module.source);
      }
    }
  }

  if (files.length > 0 && modules.size === 0)
    issues.push({
      ruleId: "ARCH-GRAPH-INCOMPLETE",
      message: `The analyzer returned no modules for ${files.length} source files.`,
    });
  for (const file of files) {
    const module = modules.get(file);
    if (!module) {
      if (modules.size > 0)
        issues.push({
          ruleId: "ARCH-GRAPH-INCOMPLETE",
          message: "A source file is missing from the dependency graph.",
          file,
        });
      continue;
    }
    // The analyzer reports built-ins without their node: prefix.
    const bare = (specifier: string) => specifier.replace(/^node:/, "");
    const seen = new Set(
      module.dependencies.map((dependency) => bare(dependency.specifier)),
    );
    for (const record of scans.get(file)?.imports ?? []) {
      if (!seen.has(bare(record.specifier)))
        issues.push({
          ruleId: "ARCH-GRAPH-INCOMPLETE",
          message: `The graph omits the import of "${record.specifier}" found by syntax analysis.`,
          file,
        });
    }
  }
  return {
    modules,
    outside: [...outside].sort(),
    cycles: [...cycles.values()].sort((a, b) =>
      a.join().localeCompare(b.join()),
    ),
    issues,
  };
}

/** Runs dependency-cruiser once per workspace with that workspace's tsconfig. */
export async function analyze(
  root: string,
  files: readonly string[],
  tsconfigFor: (workspace: string) => string | undefined,
): Promise<RunResult[]> {
  const byWorkspace = new Map<string, string[]>();
  for (const file of files) {
    const workspace = workspaceOf(file);
    if (workspace)
      byWorkspace.set(workspace, [...(byWorkspace.get(workspace) ?? []), file]);
  }
  // dependency-cruiser resolves its inputs against the working directory.
  const previous = process.cwd();
  process.chdir(root);
  const warnings: string[] = [];
  const onWarning = (warning: Error) => warnings.push(warning.message);
  process.on("warning", onWarning);
  const results: RunResult[] = [];
  try {
    for (const [workspace, members] of [...byWorkspace].sort()) {
      const tsconfig = tsconfigFor(workspace);
      warnings.length = 0;
      let output: Awaited<ReturnType<typeof cruise>>;
      try {
        output = await cruise([...members], {
          baseDir: root,
          validate: true,
          ruleSet: {
            forbidden: [
              {
                name: "ARCH-01",
                severity: "error",
                from: {},
                to: { circular: true },
              },
            ],
          },
          tsPreCompilationDeps: true,
          detectJSDocImports: true,
          doNotFollow: { path: "node_modules" },
          ...(tsconfig && { tsConfig: { fileName: tsconfig } }),
          enhancedResolveOptions: {
            exportsFields: ["exports"],
            conditionNames: ["import", "node", "default"],
          },
        });
      } catch (error) {
        return fail(
          "ARCH-ANALYSIS-ERROR",
          `dependency-cruiser failed for ${workspace}: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`,
        );
      }
      const result = output.output as unknown as {
        modules?: unknown;
        summary?: unknown;
      };
      results.push({
        workspace,
        modules: result?.modules,
        summary: result?.summary,
        warnings: [...warnings],
      });
    }
  } finally {
    process.off("warning", onWarning);
    process.chdir(previous);
  }
  return results;
}
