import type { Diagnostic, Output, Verdict } from "./config.ts";

const violationRules = new Set([
  ...Array.from(
    { length: 13 },
    (_, index) => `ARCH-${String(index + 1).padStart(2, "0")}`,
  ),
  "ARCH-LAYOUT",
  "ARCH-DYNAMIC",
]);
const issueRules = new Set([
  "ARCH-GRAPH-INCOMPLETE",
  "ARCH-PARSER-INCOMPATIBLE",
  "ARCH-ANALYSIS-ERROR",
  "ARCH-RESOLUTION-ERROR",
  "ARCH-DYNAMIC-UNANALYZED",
  "ARCH-EXCEPTION-INVALID",
]);
const maxItems = 1000;
const issueRemediation: Record<string, string> = {
  "ARCH-EXCEPTION-INVALID":
    "Fix tooling/architecture/exception-registry.ts; exceptions must be exact, justified and unique.",
  "ARCH-PARSER-INCOMPATIBLE":
    "Keep TypeScript 6 in tooling/architecture and the dependency-cruiser packageExtensions entry in pnpm-workspace.yaml, then reinstall with the frozen lockfile.",
  "ARCH-GRAPH-INCOMPLETE":
    "Fix the analyzer or installation problem; a partial dependency graph is never accepted.",
  "ARCH-RESOLUTION-ERROR":
    "Check the frozen installation and tsconfig paths so every valid import resolves.",
  "ARCH-ANALYSIS-ERROR":
    "Check the architecture tooling installation and rerun verification.",
  "ARCH-DYNAMIC-UNANALYZED":
    "Use a string-literal import()/require(), or approve this exact expression in tooling/architecture/exception-registry.ts with a reviewed reference.",
};

const text = (value: unknown, max = 600): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !/\p{Cc}/u.test(value);
const projectPath = (value: unknown): value is string =>
  text(value, 300) &&
  !value.startsWith("/") &&
  !value.includes("\\") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");

type Record_ = Record<string, unknown>;
const record = (value: unknown): value is Record_ =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Adapts the architecture worker result to the engine verdict. Anything that
 * is not an internally consistent result is an error, never a pass.
 */
export function classifyArchitecture(output: Output): Verdict {
  const invalid: Diagnostic = {
    severity: "error",
    ruleId: "ARCH-ANALYSIS-ERROR",
    message: "Architecture verifier returned an invalid or incomplete result.",
    remediation:
      "Check the architecture tooling installation and rerun verification.",
  };
  try {
    if (output.truncated || output.stderr !== "") throw new Error();
    const result: unknown = JSON.parse(output.stdout);
    if (
      !record(result) ||
      result.schemaVersion !== 1 ||
      !Array.isArray(result.violations) ||
      !Array.isArray(result.issues) ||
      !Array.isArray(result.warnings) ||
      !Array.isArray(result.applied) ||
      !Array.isArray(result.stale) ||
      typeof result.omitted !== "number" ||
      !Number.isInteger(result.omitted) ||
      result.omitted < 0 ||
      [
        result.violations,
        result.issues,
        result.warnings,
        result.applied,
        result.stale,
      ].some((list) => list.length > maxItems)
    )
      throw new Error();
    const status =
      output.exitCode === 0
        ? "passed"
        : output.exitCode === 1
          ? "failed"
          : output.exitCode === 2
            ? "error"
            : undefined;
    const findings =
      result.violations.length + result.omitted + result.stale.length;
    if (
      !status ||
      result.status !== status ||
      (status === "passed" && (findings > 0 || result.issues.length > 0)) ||
      (status === "failed" && (findings === 0 || result.issues.length > 0)) ||
      (status === "error" && result.issues.length === 0)
    )
      throw new Error();

    const diagnostics: Diagnostic[] = [];
    for (const issue of result.issues) {
      if (
        !record(issue) ||
        !issueRules.has(issue.ruleId as string) ||
        !text(issue.message)
      )
        throw new Error();
      diagnostics.push({
        severity: "error",
        ruleId: issue.ruleId as string,
        message: issue.message,
        ...(projectPath(issue.file) && { file: issue.file }),
        remediation: issueRemediation[issue.ruleId as string] as string,
      });
    }
    for (const violation of result.violations) {
      if (
        !record(violation) ||
        !violationRules.has(violation.ruleId as string) ||
        !projectPath(violation.from) ||
        !text(violation.to, 300) ||
        !text(violation.message) ||
        !text(violation.remediation) ||
        (violation.line !== undefined &&
          (!Number.isInteger(violation.line) || (violation.line as number) < 1))
      )
        throw new Error();
      const layers =
        text(violation.sourceLayer, 100) && text(violation.targetLayer, 100)
          ? ` [${violation.sourceLayer} -> ${violation.targetLayer}]`
          : "";
      diagnostics.push({
        severity: "error",
        ruleId: violation.ruleId as string,
        message: `${violation.message} (${violation.from} -> ${violation.to})${layers}`,
        file: violation.from,
        ...(violation.line !== undefined && { line: violation.line as number }),
        remediation: violation.remediation,
      });
    }
    if (result.omitted > 0)
      diagnostics.push({
        severity: "error",
        ruleId: "ARCH-ANALYSIS-ERROR",
        message: `${result.omitted} further violations were omitted from this report.`,
        remediation: "Fix the reported violations and rerun verification.",
      });
    for (const stale of result.stale) {
      if (
        !record(stale) ||
        !violationRules.has(stale.ruleId as string) ||
        !projectPath(stale.from) ||
        !text(stale.to, 300)
      )
        throw new Error();
      diagnostics.push({
        severity: "error",
        ruleId: "ARCH-EXCEPTION-STALE",
        message: `Unused architecture exception ${stale.ruleId}: ${stale.from} -> ${stale.to}`,
        file: stale.from,
        remediation:
          "Remove the stale entry from tooling/architecture/exception-registry.ts.",
      });
    }
    for (const warning of result.warnings) {
      if (
        !record(warning) ||
        !text(warning.ruleId, 60) ||
        !projectPath(warning.file) ||
        !text(warning.message)
      )
        throw new Error();
      diagnostics.push({
        severity: "warning",
        ruleId: warning.ruleId as string,
        message: warning.message,
        file: warning.file,
        ...(Number.isInteger(warning.line) && { line: warning.line as number }),
      });
    }
    for (const applied of result.applied) {
      if (
        !record(applied) ||
        !violationRules.has(applied.ruleId as string) ||
        !projectPath(applied.from) ||
        !text(applied.to, 300) ||
        !text(applied.reason) ||
        !text(applied.reference, 200)
      )
        throw new Error();
      diagnostics.push({
        severity: "info",
        ruleId: "ARCH-EXCEPTION-APPLIED",
        message: `Applied architecture exception ${applied.ruleId}: ${applied.from} -> ${applied.to} (${applied.reference}): ${applied.reason}`,
        file: applied.from,
      });
    }
    return { status, diagnostics };
  } catch {
    return { status: "error", diagnostics: [invalid] };
  }
}
