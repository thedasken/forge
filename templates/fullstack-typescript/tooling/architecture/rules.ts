import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, posix } from "node:path";
import type { Graph, GraphDependency, Issue } from "./graph.ts";
import { isProduction, layerLabel, type Owner, workspaceOf } from "./layout.ts";
import type { SourceScan } from "./scan.ts";

export interface Violation {
  ruleId: string;
  from: string;
  to: string;
  message: string;
  remediation: string;
  line?: number;
  form?: string;
  sourceLayer?: string;
  targetLayer?: string;
  cycle?: string[];
}

export interface Manifest {
  name: string;
  runtime: ReadonlySet<string>;
  development: ReadonlySet<string>;
}

export interface Context {
  root: string;
  owners: ReadonlyMap<string, Owner | undefined>;
  graph: Graph;
  scans: ReadonlyMap<string, SourceScan>;
  /** workspace directory (apps/api) -> manifest */
  manifests: ReadonlyMap<string, Manifest>;
  /** tsconfig `paths` patterns per workspace, e.g. "@/*" -> ["./src/*"] */
  aliases: ReadonlyMap<string, Record<string, string[]>>;
}

/** Explicitly enforced forbidden dependency categories (ARCH-02/03). */
export const frameworkPackages = [
  "fastify",
  "@fastify/",
  "fastify-",
  "drizzle-orm",
  "drizzle-kit",
  "pg",
  "pg-",
  "postgres",
  "zod",
] as const;
export const httpWirePackages = ["@forge/contracts", "@forge/client"] as const;

/** Explicitly prohibited HTTP client libraries in frontend code (ARCH-13). */
export const prohibitedHttpLibraries: readonly string[] = [
  "axios",
  "ky",
  "got",
  "superagent",
  "node-fetch",
  "cross-fetch",
  "isomorphic-fetch",
  "ofetch",
  "undici",
  "wretch",
];

/** The one platform file allowed to aggregate module Drizzle schemas. */
export const schemaAggregation = "apps/api/src/platform/database/schema.ts";

const remediation: Record<string, string> = {
  "ARCH-01":
    "Break the cycle by moving shared code to a lower layer or inverting one dependency.",
  "ARCH-02":
    "Keep the domain free of other layers, Fastify, Drizzle, pg, Zod and HTTP contracts; use pure code or a port.",
  "ARCH-03":
    "Depend on application ports and domain only; move framework and adapter code to infrastructure or HTTP.",
  "ARCH-04":
    "Respect the layer matrix: infrastructure and HTTP may use application and domain; not the reverse.",
  "ARCH-05":
    "Import only the provider module's public index.ts business exports, behind a port owned by the consumer.",
  "ARCH-06":
    "Break the module cycle with a port owned by the consumer or by moving the shared concept.",
  "ARCH-07":
    "Communicate through the HTTP contract: use @forge/contracts and @forge/client.",
  "ARCH-08":
    "Keep @forge/contracts free of application, client and module implementation code.",
  "ARCH-09":
    "Keep @forge/client free of application code; test-only access needs a reviewed exception.",
  "ARCH-10":
    "Import another feature only through its public entry (index.ts or <feature>-page.tsx), and never from app/.",
  "ARCH-11":
    "Keep shared UI and shared helpers independent of features and app composition.",
  "ARCH-12":
    "Declare the dependency in the importing workspace manifest, or fix the import path.",
  "ARCH-13":
    "Call the backend through the generated @forge/client instead of direct HTTP access.",
  "ARCH-DYNAMIC":
    "Use a string-literal import()/require(), or approve this exact expression in tooling/architecture/exception-registry.ts with a reviewed reference.",
  "ARCH-LAYOUT":
    "Move the file into the documented layout, or extend tooling/architecture/layout.ts after human review.",
};

/** Rules an exception may name: ARCH-01..13 and approved dynamic expressions. */
export const knownRules = Object.keys(remediation).filter(
  (id) => /^ARCH-\d\d$/.test(id) || id === "ARCH-DYNAMIC",
);

export const dynamicRemediation = remediation["ARCH-DYNAMIC"] as string;

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] as string);
}

const matches = (name: string, list: readonly string[]) =>
  list.some((entry) =>
    entry.endsWith("/") || entry.endsWith("-")
      ? name.startsWith(entry)
      : name === entry || name.startsWith(`${entry}/`),
  );

const isBuiltin = (specifier: string) =>
  specifier.startsWith("node:") ||
  builtinModules.includes(packageName(specifier));

export interface Outcome {
  violations: Violation[];
  issues: Issue[];
}

export function evaluate(context: Context): Outcome {
  const violations: Violation[] = [];
  const issues: Issue[] = [];
  const { owners, graph, scans } = context;

  function add(
    ruleId: string,
    from: string,
    to: string,
    message: string,
    extra: Partial<Violation> = {},
  ) {
    violations.push({
      ruleId,
      from,
      to,
      message,
      remediation: remediation[ruleId] as string,
      ...extra,
    });
  }

  // Source files outside the documented layout never silently bypass rules.
  for (const [file, owner] of owners)
    if (!owner)
      add(
        "ARCH-LAYOUT",
        file,
        file,
        "Source file is outside the documented architecture layout.",
      );
  for (const file of graph.outside)
    add(
      "ARCH-LAYOUT",
      file,
      file,
      "Imported first-party TypeScript file is outside the analysed layout.",
    );

  for (const cycle of graph.cycles)
    add(
      "ARCH-01",
      cycle[0] as string,
      (cycle[1] ?? cycle[0]) as string,
      `File dependency cycle: ${[...cycle, cycle[0]].join(" -> ")}`,
      { cycle },
    );

  for (const [file, module] of graph.modules) {
    const source = owners.get(file);
    if (!source) continue;
    for (const dependency of module.dependencies) {
      if (dependency.coreModule) continue;
      const record = scans
        .get(file)
        ?.imports.find((entry) => entry.specifier === dependency.specifier);
      const line = record?.line;
      const form = dependency.typeOnly
        ? "type-only import"
        : (record?.form ?? "import");
      const base = { ...(line !== undefined && { line }), form };
      const specifier = dependency.specifier;
      const workspace = workspaceOf(file) as string;
      const alias =
        specifier.startsWith("@/") ||
        Object.keys(context.aliases.get(workspace) ?? {}).some(
          (pattern) => aliasMatch(pattern, specifier) !== undefined,
        );
      const bare =
        !alias && !specifier.startsWith(".") && !specifier.startsWith("/");

      if (dependency.couldNotResolve) {
        unresolved(file, source, workspace, dependency, base);
        continue;
      }
      const resolved = dependency.resolved;
      if (resolved === undefined) continue;
      const first =
        !resolved.startsWith("node_modules/") &&
        !resolved.includes("/node_modules/");

      if (bare && !specifier.startsWith("#")) {
        declared(file, source, workspace, specifier, dependency, base);
        if (!first) externalRules(file, source, packageName(specifier), base);
      }
      if (first) {
        const target = owners.get(resolved);
        if (!target) continue; // assets and non-TypeScript files
        internal(file, source, resolved, target, dependency, base);
      }
    }

    entryWildcards(file, source);
    http(file, source);
  }

  function unresolved(
    file: string,
    source: Owner,
    workspace: string,
    dependency: GraphDependency,
    base: Partial<Violation>,
  ) {
    const specifier = dependency.specifier;
    const manifest = context.manifests.get(workspace);
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      if (localCandidateExists(context.root, file, specifier))
        issues.push({
          ruleId: "ARCH-RESOLUTION-ERROR",
          message: `The analyzer could not resolve the existing local import "${specifier}".`,
          file,
        });
      else
        add(
          "ARCH-12",
          file,
          specifier,
          `Local import "${specifier}" does not resolve to a file.`,
          base,
        );
      return;
    }
    const alias = Object.keys(context.aliases.get(workspace) ?? {}).find(
      (pattern) => aliasMatch(pattern, specifier) !== undefined,
    );
    if (alias || specifier.startsWith("@/") || specifier.startsWith("#")) {
      if (alias && aliasTargetExists(context, workspace, alias, specifier))
        issues.push({
          ruleId: "ARCH-RESOLUTION-ERROR",
          message: `The analyzer could not resolve the valid alias import "${specifier}".`,
          file,
        });
      else
        add(
          "ARCH-12",
          file,
          specifier,
          `Alias import "${specifier}" does not resolve to a file.`,
          base,
        );
      return;
    }
    const name = packageName(specifier);
    if (isBuiltin(specifier)) return;
    if (
      !manifest ||
      !(manifest.runtime.has(name) || manifest.development.has(name))
    ) {
      add(
        "ARCH-12",
        file,
        name,
        `Package "${name}" is imported but not declared by ${workspace}.`,
        base,
      );
      return;
    }
    issues.push({
      ruleId: "ARCH-RESOLUTION-ERROR",
      message: `Declared package "${name}" could not be resolved; check the frozen installation.`,
      file,
    });
    if (source) externalRules(file, source, name, base);
  }

  function declared(
    file: string,
    source: Owner,
    workspace: string,
    specifier: string,
    dependency: GraphDependency,
    base: Partial<Violation>,
  ) {
    if (isBuiltin(specifier)) return;
    const name = packageName(specifier);
    const manifest = context.manifests.get(workspace);
    if (!manifest) return;
    if (name === manifest.name) return;
    if (manifest.runtime.has(name)) return;
    if (manifest.development.has(name)) {
      if (!isProduction(source) || dependency.typeOnly) return;
      add(
        "ARCH-12",
        file,
        name,
        `Production code imports "${name}", which ${workspace} declares only as a development dependency.`,
        base,
      );
      return;
    }
    add(
      "ARCH-12",
      file,
      name,
      `Package "${name}" is imported but not declared by ${workspace}.`,
      base,
    );
  }

  function externalRules(
    file: string,
    source: Owner,
    name: string,
    base: Partial<Violation>,
  ) {
    if (source.area !== "api" || source.test) return;
    if (source.kind !== "domain" && source.kind !== "application") return;
    if (matches(name, frameworkPackages)) {
      const id = source.kind === "domain" ? "ARCH-02" : "ARCH-03";
      add(id, file, name, `${source.kind} code must not depend on "${name}".`, {
        ...base,
        sourceLayer: layerLabel(source),
      });
    }
  }

  function internal(
    file: string,
    source: Owner,
    path: string,
    target: Owner,
    dependency: GraphDependency,
    base: Partial<Violation>,
  ) {
    const common = {
      ...base,
      sourceLayer: layerLabel(source),
      targetLayer: layerLabel(target),
    };
    const report = (ruleId: string, message: string) =>
      add(ruleId, file, path, message, common);
    const name = dependency.specifier;

    // Application and package boundaries.
    if (
      (source.area === "web" && target.area === "api") ||
      (source.area === "api" && target.area === "web")
    )
      return report(
        "ARCH-07",
        `${source.area} source must not depend on ${target.area} source.`,
      );
    if (source.area === "contracts" && target.area !== "contracts")
      return report(
        "ARCH-08",
        `@forge/contracts must not depend on ${target.area} code.`,
      );
    if (
      source.area === "client" &&
      (target.area === "api" || target.area === "web")
    )
      return report(
        "ARCH-09",
        `@forge/client must not depend on ${target.area} code.`,
      );
    if (
      source.area !== target.area &&
      (name.startsWith(".") || name.startsWith("/"))
    )
      return report(
        "ARCH-12",
        `Relative import crosses the workspace boundary into ${workspaceOf(path)}; import the package instead.`,
      );

    if (
      source.area === "api" &&
      !source.test &&
      (source.kind === "domain" || source.kind === "application") &&
      (target.area === "contracts" || target.area === "client")
    )
      return report(
        source.kind === "domain" ? "ARCH-02" : "ARCH-03",
        `${source.kind} code must not depend on HTTP contracts or the generated client.`,
      );

    const areaRule: Record<string, string> = {
      api: "ARCH-04",
      web: "ARCH-10",
      contracts: "ARCH-08",
      client: "ARCH-09",
    };
    if (isProduction(source) && !isProduction(target)) {
      // Roles, not filename suffixes: helpers in test, integration, tooling or
      // configuration locations are never production dependencies. Ambient
      // declarations carry no runtime code and stay importable.
      if (target.kind !== "declaration")
        return report(
          areaRule[source.area] as string,
          target.testOnly
            ? "Production code must not import test-only code."
            : `Production code must not import ${target.kind === "config" ? "configuration" : target.kind === "api-tooling" ? "development tooling" : "non-production"} code.`,
        );
    }

    if (source.area === "api" && target.area === "api")
      return apiRules(file, source, path, target, dependency, report);
    if (source.area === "web" && target.area === "web")
      return webRules(source, target, report);
  }

  function apiRules(
    file: string,
    source: Owner,
    path: string,
    target: Owner,
    dependency: GraphDependency,
    report: (ruleId: string, message: string) => void,
  ) {
    const moduleKinds = [
      "domain",
      "application",
      "infrastructure",
      "http",
      "entry",
      "module-testing",
    ];
    const inModule = moduleKinds.includes(source.kind);
    const targetInModule = moduleKinds.includes(target.kind);
    const relaxed = source.test;

    if (targetInModule && (!inModule || source.unit !== target.unit)) {
      if (inModule) {
        if (target.kind !== "entry")
          return report(
            "ARCH-05",
            `Module "${source.unit}" imports a private ${target.kind} file of module "${target.unit}".`,
          );
        const names = compositionOnly(path).filter((name) =>
          importedNames(file, dependency.specifier).includes(name),
        );
        const opaque =
          compositionOnly(path).length > 0 &&
          importedNames(file, dependency.specifier).some(
            (name) => name === "*" || name === "default",
          );
        if (names.length > 0 || opaque)
          return report(
            "ARCH-05",
            `Module "${source.unit}" imports composition-only export(s) ${names.join(", ") || "(namespace)"} of module "${target.unit}".`,
          );
        if (!relaxed) {
          if (source.kind === "domain")
            return report(
              "ARCH-02",
              "Domain code must not depend on another module.",
            );
          if (source.kind === "application")
            return report(
              "ARCH-03",
              "Application code must reach another module through a port implemented in infrastructure.",
            );
          if (source.kind === "http" || source.kind === "entry")
            return report(
              "ARCH-04",
              `${source.kind} code must not depend on another module; use an infrastructure adapter.`,
            );
        }
        return;
      }
      if (
        source.kind === "platform" &&
        path.startsWith("apps/api/src/modules/")
      ) {
        const allowed =
          file === schemaAggregation &&
          target.kind === "infrastructure" &&
          path.endsWith("/infrastructure/schema.ts");
        if (!allowed)
          report(
            "ARCH-04",
            "Platform code must not depend on business modules except schema aggregation.",
          );
      }
      return;
    }

    if (source.kind === "platform" && target.kind === "composition")
      return report(
        "ARCH-04",
        "Platform code must not depend on composition roots.",
      );
    if (relaxed || !inModule) {
      if (
        source.kind === "platform" &&
        (target.kind === "api-testing" || target.kind === "api-tooling")
      )
        return report(
          "ARCH-04",
          "Platform code must not depend on test or tooling code.",
        );
      return;
    }

    const rule = { domain: "ARCH-02", application: "ARCH-03" } as Record<
      string,
      string
    >;
    const allowed: Record<string, string[]> = {
      domain: ["domain"],
      application: ["application", "domain"],
      infrastructure: ["infrastructure", "application", "domain"],
      http: ["http", "application", "domain"],
      entry: ["application", "domain", "http", "infrastructure"],
      "module-testing": [...moduleKinds],
    };
    if (target.area === "api" && targetInModule) {
      if (!allowed[source.kind]?.includes(target.kind))
        report(
          rule[source.kind] ?? "ARCH-04",
          `${source.kind} must not depend on ${target.kind} (same module).`,
        );
      return;
    }
    // Non-module targets inside the API: platform, composition, testing, tooling.
    if (source.kind === "module-testing") return;
    if (source.kind === "domain" || source.kind === "application")
      return report(
        rule[source.kind] as string,
        `${source.kind} must not depend on ${target.kind} code.`,
      );
    if (target.kind !== "platform")
      report(
        "ARCH-04",
        `${source.kind} must not depend on ${target.kind} code.`,
      );
  }

  function webRules(
    source: Owner,
    target: Owner,
    report: (ruleId: string, message: string) => void,
  ) {
    if (source.test || !isProduction(source)) return;
    if (source.kind === "app") {
      if (target.kind === "feature" && !target.publicEntry)
        report(
          "ARCH-10",
          `App composition imports private file of feature "${target.unit}".`,
        );
      return;
    }
    if (source.kind === "feature") {
      if (target.kind === "app")
        return report(
          "ARCH-10",
          "Features must not depend on app composition.",
        );
      if (
        target.kind === "feature" &&
        target.unit !== source.unit &&
        !target.publicEntry
      )
        report(
          "ARCH-10",
          `Feature "${source.unit}" imports a private file of feature "${target.unit}".`,
        );
      return;
    }
    if (
      (source.kind === "shared-ui" || source.kind === "shared") &&
      (target.kind === "feature" || target.kind === "app")
    )
      report("ARCH-11", `Shared code must not depend on ${target.kind} code.`);
  }

  function importedNames(file: string, specifier: string): string[] {
    return (
      scans
        .get(file)
        ?.imports.filter((entry) => entry.specifier === specifier)
        .flatMap((entry) => entry.names) ?? []
    );
  }

  /**
   * Names a module's index exports whose origin is an infrastructure or HTTP
   * file: direct or renamed re-exports, imported bindings exported locally,
   * namespace exports, re-export chains through other files, and local
   * declarations that reference such an import. Origins are followed through
   * statically resolvable import specifiers only.
   */
  function compositionOnly(entry: string): string[] {
    const names = new Set<string>();
    for (const record of scans.get(entry)?.exportOrigins ?? []) {
      if (record.exported === "*") continue; // wildcards are ARCH-05 on their own
      if (
        record.origins.some((origin) =>
          reaches(
            resolveFrom(entry, origin.specifier),
            origin.original,
            new Set(),
          ),
        )
      )
        names.add(record.exported);
    }
    return [...names];
  }

  function resolveFrom(file: string, specifier: string): string | undefined {
    return graph.modules
      .get(file)
      ?.dependencies.find((dependency) => dependency.specifier === specifier)
      ?.resolved;
  }

  /** True when `name` of `file` originates in an infrastructure or HTTP file. */
  function reaches(
    file: string | undefined,
    name: string,
    seen: Set<string>,
  ): boolean {
    if (file === undefined || seen.has(`${file}\0${name}`)) return false;
    seen.add(`${file}\0${name}`);
    const kind = owners.get(file)?.kind;
    if (kind === "http" || kind === "infrastructure") return true;
    const records = scans.get(file)?.exportOrigins ?? [];
    return records
      .filter(
        (record) =>
          name === "*" || record.exported === name || record.exported === "*",
      )
      .some((record) =>
        record.origins.some((origin) =>
          reaches(
            resolveFrom(file, origin.specifier),
            record.exported === "*" && name !== "*" ? name : origin.original,
            seen,
          ),
        ),
      );
  }

  function entryWildcards(file: string, source: Owner) {
    const entry =
      (source.kind === "entry" && source.area === "api") ||
      (source.kind === "feature" &&
        source.publicEntry &&
        /index\.tsx?$/.test(file));
    if (!entry) return;
    for (const reExport of scans.get(file)?.reExports ?? []) {
      if (reExport.exported !== "*") continue;
      add(
        source.area === "api" ? "ARCH-05" : "ARCH-10",
        file,
        reExport.specifier,
        "Public entries must use explicit named re-exports, not wildcard re-exports.",
        { sourceLayer: layerLabel(source) },
      );
    }
  }

  function http(file: string, source: Owner) {
    if (
      source.area !== "web" ||
      !["app", "feature", "shared-ui", "shared"].includes(source.kind) ||
      source.test
    )
      return;
    const scan = scans.get(file);
    for (const finding of scan?.http ?? [])
      add(
        "ARCH-13",
        file,
        finding.identity,
        `Direct HTTP access (${finding.identity.slice(7)}) in frontend code.`,
        {
          line: finding.line,
          sourceLayer: layerLabel(source),
        },
      );
    for (const record of scan?.imports ?? []) {
      const name = packageName(record.specifier);
      if (prohibitedHttpLibraries.includes(name))
        add(
          "ARCH-13",
          file,
          `package:${name}`,
          `Frontend code imports the HTTP client library "${name}".`,
          {
            line: record.line,
            sourceLayer: layerLabel(source),
          },
        );
    }
  }

  moduleCycles();
  function moduleCycles() {
    const edges = new Map<string, Map<string, [string, string]>>();
    const production = (owner: Owner | undefined) =>
      owner?.area === "api" &&
      !owner.test &&
      ["domain", "application", "infrastructure", "http", "entry"].includes(
        owner.kind,
      );
    for (const [file, module] of graph.modules) {
      const source = owners.get(file);
      if (!production(source) || !source?.unit) continue;
      for (const dependency of module.dependencies) {
        const target = dependency.resolved
          ? owners.get(dependency.resolved)
          : undefined;
        if (!production(target) || !target?.unit || target.unit === source.unit)
          continue;
        const row = edges.get(source.unit) ?? new Map();
        if (!row.has(target.unit))
          row.set(target.unit, [file, dependency.resolved]);
        edges.set(source.unit, row);
      }
    }
    for (const component of stronglyConnected(edges)) {
      const path = cyclePath(component, edges);
      const samples = path.slice(0, -1).map((unit, index) => {
        const sample = edges.get(unit)?.get(path[index + 1] as string);
        return `${unit} -> ${path[index + 1]} (${sample?.[0]} imports ${sample?.[1]})`;
      });
      const first = edges.get(path[0] as string)?.get(path[1] as string) as [
        string,
        string,
      ];
      add(
        "ARCH-06",
        first[0],
        first[1],
        `Module dependency cycle: ${path.join(" -> ")}. ${samples.join("; ")}`,
        { cycle: path },
      );
    }
  }

  return { violations, issues };
}

/** Tarjan's algorithm; returns components with more than one node. */
export function stronglyConnected(
  edges: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const result: string[][] = [];
  const nodes = new Set<string>([...edges.keys()]);
  for (const row of edges.values())
    for (const key of row.keys()) nodes.add(key);
  function visit(node: string) {
    index.set(node, counter);
    low.set(node, counter++);
    stack.push(node);
    onStack.add(node);
    for (const next of edges.get(node)?.keys() ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(
          node,
          Math.min(low.get(node) as number, low.get(next) as number),
        );
      } else if (onStack.has(next)) {
        low.set(
          node,
          Math.min(low.get(node) as number, index.get(next) as number),
        );
      }
    }
    if (low.get(node) === index.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop() as string;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) result.push(component.sort());
    }
  }
  for (const node of [...nodes].sort()) if (!index.has(node)) visit(node);
  return result.sort((a, b) => (a[0] as string).localeCompare(b[0] as string));
}

/** A shortest cycle through the smallest member of a strongly connected component. */
function cyclePath(
  component: readonly string[],
  edges: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
): string[] {
  const members = new Set(component);
  const start = component[0] as string;
  const previous = new Map<string, string>();
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const next of [...(edges.get(node)?.keys() ?? [])].sort()) {
      if (!members.has(next)) continue;
      if (next === start) {
        const path = [start];
        for (let at = node; at !== start; at = previous.get(at) as string)
          path.splice(1, 0, at);
        return [...path, start];
      }
      if (!previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
    }
  }
  return [start, start];
}

const candidateSuffixes = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  "/index.ts",
  "/index.tsx",
  ".d.ts",
];

function localCandidateExists(root: string, from: string, specifier: string) {
  const base = specifier.startsWith("/")
    ? specifier
    : posix.join(dirname(from), specifier);
  const bases = [base, base.replace(/\.(?:[cm]?js|jsx)$/, "")];
  return bases.some((candidate) =>
    candidateSuffixes.some((suffix) =>
      existsSync(join(root, `${candidate}${suffix}`)),
    ),
  );
}

function aliasMatch(pattern: string, specifier: string): string | undefined {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === specifier ? "" : undefined;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  return specifier.startsWith(prefix) &&
    specifier.endsWith(suffix) &&
    specifier.length >= prefix.length + suffix.length
    ? specifier.slice(prefix.length, specifier.length - suffix.length)
    : undefined;
}

function aliasTargetExists(
  context: Context,
  workspace: string,
  pattern: string,
  specifier: string,
) {
  const captured = aliasMatch(pattern, specifier) as string;
  return (context.aliases.get(workspace)?.[pattern] ?? []).some((target) => {
    const substituted = target.replace("*", captured);
    return localCandidateExists(
      context.root,
      `${workspace}/_`,
      `/${posix.join(workspace, substituted)}`,
    );
  });
}
