// Source layout and ownership policy. Every analysed file is classified here
// from its project-relative path alone, so new modules and features are
// discovered without a hardcoded list. Anything outside the documented layout
// is reported (ARCH-LAYOUT) instead of silently escaping the rules.

export type Area = "api" | "web" | "contracts" | "client";

export type Kind =
  // apps/api
  | "domain"
  | "application"
  | "infrastructure"
  | "http"
  | "entry" // modules/<m>/index.ts
  | "module-testing" // modules/<m>/testing/**
  | "platform"
  | "composition" // the explicit composition roots (see compositionRoots)
  | "api-testing" // apps/api/src/testing/**
  | "api-tooling" // apps/api/tooling/**
  | "api-integration" // apps/api/integration/**
  // apps/web
  | "app" // src/app/** and src/main.tsx
  | "feature"
  | "shared-ui" // src/components/ui/**
  | "shared" // src/lib/**
  | "web-test" // test/** test files
  | "web-test-support" // test/** helpers that are not tests
  // packages
  | "contracts"
  | "client-src"
  | "client-generated"
  | "client-test" // test/** test files and helpers
  | "client-test-generated"
  // any area
  | "config"
  | "declaration"; // *.d.ts: inventoried, checked for package boundaries only

export interface Owner {
  area: Area;
  kind: Kind;
  /** Backend module name or frontend feature name. */
  unit?: string;
  /** Test file: relaxed layer rules, but never exempt from package rules. */
  test: boolean;
  /** Test-only implementation or fixture that production code must not import. */
  testOnly: boolean;
  /** Public entry of a frontend feature (index or <feature>-page). */
  publicEntry?: boolean;
}

export const sourceExtensions = [".ts", ".tsx", ".mts", ".cts"] as const;

const testFile = /\.(?:test|spec)\.[cm]?tsx?$/;

/**
 * The only production files that may assemble modules, platform and adapters.
 * A root-level source file is never a composition root by location: adding one
 * is an architectural policy change made here after human review, and an
 * unlisted file directly in apps/api/src fails as ARCH-LAYOUT.
 */
export const compositionRoots: ReadonlySet<string> = new Set([
  "apps/api/src/app.ts",
  "apps/api/src/server.ts",
]);

/** The one web entry point; other root-level web files are not composition. */
const webEntry = "apps/web/src/main.tsx";

/** Directories that are never source: dependencies, builds, reports, artifacts. */
export const excludedDirectories: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "test-results",
  "playwright-report",
  ".forge",
  ".git",
  ".cache",
  ".turbo",
  ".pnpm-store",
  "pgdata",
  "postgres-data",
]);

const backendLayers: Record<string, Kind> = {
  domain: "domain",
  application: "application",
  infrastructure: "infrastructure",
};

function owner(
  area: Area,
  kind: Kind,
  path: string,
  extra: Partial<Owner> = {},
): Owner {
  const isTest = testFile.test(path);
  return {
    area,
    kind,
    test: isTest,
    testOnly:
      isTest ||
      kind === "module-testing" ||
      kind === "api-testing" ||
      kind === "api-integration" ||
      kind === "web-test-support" ||
      kind === "client-test" ||
      kind === "client-test-generated",
    ...extra,
  };
}

function classifyApi(path: string, rest: string[]): Owner | undefined {
  const [top, ...tail] = rest;
  const file = rest.at(-1) ?? "";
  if (top === "src") {
    const [dir, ...inner] = tail;
    if (compositionRoots.has(path)) return owner("api", "composition", path);
    // Root-level tests exercise the composition roots; they are never production.
    if (tail.length === 1 && testFile.test(file))
      return owner("api", "composition", path);
    if (dir === "platform" && inner.length > 0)
      return owner("api", "platform", path);
    if (dir === "testing" && inner.length > 0)
      return owner("api", "api-testing", path);
    if (dir === "modules" && inner.length >= 2) {
      const [unit, layer, ...more] = inner as [string, string, ...string[]];
      if (inner.length === 2 && layer === "index.ts")
        return owner("api", "entry", path, { unit });
      if (backendLayers[layer] && more.length > 0)
        return owner("api", backendLayers[layer], path, { unit });
      if (layer === "interface" && more[0] === "http" && more.length > 1)
        return owner("api", "http", path, { unit });
      if (layer === "testing" && more.length > 0)
        return owner("api", "module-testing", path, { unit });
    }
    return undefined;
  }
  if (top === "integration" && tail.length > 0)
    return owner("api", "api-integration", path);
  if (top === "tooling" && tail.length > 0)
    return owner("api", "api-tooling", path);
  if (rest.length === 1) return owner("api", "config", path);
  return undefined;
}

function classifyWeb(path: string, rest: string[]): Owner | undefined {
  const [top, ...tail] = rest;
  if (top === "src") {
    const [dir, ...inner] = tail;
    if (path === webEntry) return owner("web", "app", path);
    if (dir === "app" && inner.length > 0) return owner("web", "app", path);
    if (dir === "components" && inner[0] === "ui" && inner.length > 1)
      return owner("web", "shared-ui", path);
    if (dir === "lib" && inner.length > 0) return owner("web", "shared", path);
    if (dir === "features" && inner.length >= 2) {
      const [unit, ...more] = inner as [string, ...string[]];
      const name = more.join("/");
      return owner("web", "feature", path, {
        unit,
        publicEntry:
          more.length === 1 &&
          (/^index\.tsx?$/.test(name) || name === `${unit}-page.tsx`),
      });
    }
    return undefined;
  }
  if (top === "test" && tail.length > 0)
    return owner(
      "web",
      testFile.test(path) ? "web-test" : "web-test-support",
      path,
    );
  if (rest.length === 1) return owner("web", "config", path);
  return undefined;
}

function workspaceArea(name: string): Area {
  return name === "api" || name === "web" || name === "contracts"
    ? name
    : "client";
}

/** Returns undefined when the file is outside the documented layout. */
export function classify(path: string): Owner | undefined {
  const parts = path.split("/");
  const [root, name, ...rest] = parts;
  if (rest.length === 0) return undefined;
  if (
    path.endsWith(".d.ts") &&
    ((root === "apps" && (name === "api" || name === "web")) ||
      (root === "packages" && (name === "contracts" || name === "client")))
  )
    return owner(workspaceArea(name), "declaration", path);
  if (root === "apps" && name === "api") return classifyApi(path, rest);
  if (root === "apps" && name === "web") return classifyWeb(path, rest);
  if (root === "packages" && name === "contracts") {
    if (rest[0] === "src" && rest.length > 1)
      return owner("contracts", "contracts", path);
    if (rest.length === 1) return owner("contracts", "config", path);
    return undefined;
  }
  if (root === "packages" && name === "client") {
    if (rest[0] === "src" && rest.length > 1)
      return owner("client", "client-src", path);
    if (rest[0] === "generated" && rest.length > 1)
      return owner("client", "client-generated", path);
    if (rest[0] === "test" && rest[1] === "generated" && rest.length > 2)
      return owner("client", "client-test-generated", path);
    if (rest[0] === "test" && rest.length > 1)
      return owner("client", "client-test", path);
    if (rest.length === 1) return owner("client", "config", path);
    return undefined;
  }
  return undefined;
}

/** Workspace root containing a project-relative path (apps/x or packages/x). */
export function workspaceOf(path: string): string | undefined {
  const [root, name] = path.split("/");
  return (root === "apps" || root === "packages") && name
    ? `${root}/${name}`
    : undefined;
}

export function layerLabel(value: Owner): string {
  return value.unit ? `${value.kind}:${value.unit}` : value.kind;
}

/**
 * Production code: not a test, test support, integration helper, tooling or
 * configuration. Production code may import only production code (and
 * ambient declarations); see ARCH-04/10 in rules.ts.
 */
export function isProduction(value: Owner): boolean {
  return (
    !value.test &&
    !value.testOnly &&
    value.kind !== "declaration" &&
    value.kind !== "api-tooling" &&
    value.kind !== "api-integration" &&
    value.kind !== "config"
  );
}
