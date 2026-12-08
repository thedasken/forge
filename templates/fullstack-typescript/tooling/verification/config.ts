export const profiles = ["fast", "standard", "full"] as const;
export type Profile = (typeof profiles)[number];

export interface Output {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  message: string;
  ruleId?: string;
  expected?: string;
  observed?: string;
  prerequisite?: string;
  remediation?: string;
  source?: string;
  file?: string;
  line?: number;
}

export interface Verdict {
  status: "passed" | "failed" | "error";
  diagnostics: Diagnostic[];
}

interface CheckDefinition {
  id: string;
  profile: Profile;
  required: boolean;
  environment?: true;
  dependencies?: readonly string[];
  resources?: readonly string[];
}

export type Check = CheckDefinition &
  (
    | {
        unavailable: string;
        command?: never;
        timeoutMs?: never;
        classify?: never;
        launchFailure?: never;
        privateScratch?: never;
      }
    | {
        unavailable?: never;
        command: readonly [string, ...string[]];
        timeoutMs: number;
        classify?: (output: Output) => Verdict;
        launchFailure?: Diagnostic;
        privateScratch?: true | { prepareFailure: Diagnostic };
      }
  );

const identifier = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const maxTimerMs = 2 ** 31 - 1;

export function resolveChecks(
  checks: readonly Check[],
  profile: Profile,
  targets: readonly string[],
  concurrency: number,
  environmentOnly = false,
): Check[] {
  if (
    !profiles.includes(profile) ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1
  ) {
    throw new Error(
      "Expected a valid profile and a positive integer concurrency.",
    );
  }
  const byId = new Map<string, Check>();
  if (!Array.isArray(checks) || checks.length === 0) {
    throw new Error("Expected at least one check.");
  }
  for (const check of checks as readonly Check[]) {
    if (!check || typeof check.id !== "string" || !identifier.test(check.id)) {
      throw new Error("Invalid check ID.");
    }
    if (byId.has(check.id)) throw new Error(`Duplicate check ID: ${check.id}`);
    if (
      !profiles.includes(check.profile) ||
      typeof check.required !== "boolean" ||
      (check.environment !== undefined && check.environment !== true)
    ) {
      throw new Error(`Invalid profile or required flag: ${check.id}`);
    }
    for (const list of [check.dependencies, check.resources]) {
      if (
        list !== undefined &&
        (!Array.isArray(list) ||
          [...list].some(
            (id) => typeof id !== "string" || !identifier.test(id),
          ) ||
          new Set(list).size !== list.length)
      ) {
        throw new Error(`Invalid dependencies or resources: ${check.id}`);
      }
    }
    if (check.unavailable !== undefined) {
      if (
        typeof check.unavailable !== "string" ||
        !check.unavailable.trim() ||
        check.command !== undefined ||
        check.timeoutMs !== undefined ||
        check.classify !== undefined ||
        check.launchFailure !== undefined ||
        check.privateScratch !== undefined
      ) {
        throw new Error(`Invalid unavailable check: ${check.id}`);
      }
    } else if (
      !Array.isArray(check.command) ||
      !check.command[0]?.trim?.() ||
      [...check.command].some(
        (arg) => typeof arg !== "string" || arg.includes("\0"),
      ) ||
      !Number.isInteger(check.timeoutMs) ||
      check.timeoutMs < 1 ||
      check.timeoutMs > maxTimerMs ||
      (check.classify !== undefined && typeof check.classify !== "function") ||
      (check.privateScratch !== undefined &&
        check.privateScratch !== true &&
        (check.privateScratch === null ||
          typeof check.privateScratch !== "object" ||
          typeof check.privateScratch.prepareFailure?.message !== "string" ||
          check.privateScratch.prepareFailure.severity !== "error"))
    ) {
      throw new Error(`Invalid command, timeout or classifier: ${check.id}`);
    }
    byId.set(check.id, check);
  }

  const sorted = new Map<string, Check>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (sorted.has(id)) return;
    if (visiting.has(id)) throw new Error(`Dependency cycle at ${id}`);
    const check = byId.get(id);
    if (!check) throw new Error(`Unknown check: ${id}`);
    visiting.add(id);
    for (const dependency of check.dependencies ?? []) {
      visit(dependency);
      if (check.environment && !byId.get(dependency)?.environment) {
        throw new Error(
          `Environment check ${id} depends on application check ${dependency}`,
        );
      }
    }
    visiting.delete(id);
    sorted.set(id, check);
  }
  for (const id of byId.keys()) visit(id);

  const selected = new Set<string>();
  const required = new Set<string>();
  function select(id: string, mandatory: boolean) {
    if (required.has(id) || (selected.has(id) && !mandatory)) return;
    const check = byId.get(id);
    if (!check) throw new Error(`Unknown check: ${id}`);
    selected.add(id);
    if (mandatory) required.add(id);
    for (const dependency of check.dependencies ?? [])
      select(dependency, mandatory);
  }
  if (targets.length) {
    for (const id of targets) select(id, true);
  } else {
    for (const check of checks) {
      if (
        (!environmentOnly || check.environment) &&
        profiles.indexOf(check.profile) <= profiles.indexOf(profile)
      )
        select(check.id, check.required);
    }
  }
  if (selected.size === 0) throw new Error("No checks selected.");
  if (required.size === 0) {
    throw new Error(
      `Profile ${profile} must select at least one required check.`,
    );
  }
  return [...sorted.values()]
    .filter((check) => selected.has(check.id))
    .map((check) => ({ ...check, required: required.has(check.id) }));
}
