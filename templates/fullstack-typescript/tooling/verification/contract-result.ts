import type { Diagnostic, Output, Verdict } from "./config.ts";

export const artifactRoots = [
  "packages/client/generated",
  "packages/client/test/generated",
] as const;

const driftRemediation =
  "Run pnpm contracts:generate and review the generated changes.";
const rules = {
  "CONTRACT-DRIFT": ["failed", "Generated contract differs", driftRemediation],
  "CONTRACT-MISSING": [
    "failed",
    "Generated contract is missing",
    driftRemediation,
  ],
  "CONTRACT-EXTRA": [
    "failed",
    "Unexpected generated contract",
    driftRemediation,
  ],
  "CONTRACT-NONDETERMINISTIC": [
    "failed",
    "Independent contract generations differ",
    "Check the exporter and client generator for environment-dependent output.",
  ],
  "CONTRACT-GENERATION-ERROR": [
    "error",
    "Offline contract generation could not complete",
    "Check the local frozen installation and the OpenAPI and Orval generation configuration.",
  ],
  "CONTRACT-CLEANUP-ERROR": [
    "error",
    "Could not remove the first contract generation snapshot",
    "Check temporary directory permissions before rerunning verification.",
  ],
  "CONTRACT-SNAPSHOT-ERROR": [
    "error",
    "Could not capture or prepare a safe contract snapshot",
    "Check temporary space, project file permissions and the documented snapshot layout.",
  ],
  "CONTRACT-SOURCE-CHANGED": [
    "error",
    "Project inputs or generated artifacts changed during contract verification",
    "Finish the concurrent edits or generation and rerun verification.",
  ],
} as const;

export type ContractIssue = { ruleId: keyof typeof rules; file?: string };

function artifactPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    artifactRoots.some((root) => path.startsWith(`${root}/`)) &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..") &&
    !/[\\\p{Cc}]/u.test(path)
  );
}

export function classifyContracts(output: Output): Verdict {
  const invalid: Diagnostic = {
    severity: "error",
    ruleId: "CONTRACT-GENERATION-ERROR",
    message: "Contract verifier returned an invalid or incomplete result.",
    remediation: "Check the local toolchain and rerun contract verification.",
  };
  try {
    if (output.truncated || output.stderr !== "") throw new Error();
    const result = JSON.parse(output.stdout);
    if (result?.schemaVersion !== 1 || !Array.isArray(result.issues))
      throw new Error();
    const status =
      output.exitCode === 0
        ? "passed"
        : output.exitCode === 1
          ? "failed"
          : output.exitCode === 2
            ? "error"
            : undefined;
    if (!status || (status === "passed") !== (result.issues.length === 0))
      throw new Error();
    if (status === "error" && result.issues.length !== 1) throw new Error();
    const diagnostics: Diagnostic[] = [];
    const files = new Set<string>();
    const nonDeterministic =
      result.issues[0]?.ruleId === "CONTRACT-NONDETERMINISTIC";
    for (const issue of result.issues as ContractIssue[]) {
      if (
        !issue ||
        typeof issue.ruleId !== "string" ||
        !Object.hasOwn(rules, issue.ruleId) ||
        Object.keys(issue).some((key) => key !== "ruleId" && key !== "file") ||
        (issue.ruleId === "CONTRACT-NONDETERMINISTIC") !== nonDeterministic
      )
        throw new Error();
      const [expected, message, remediation] = rules[issue.ruleId];
      if (
        expected !== status ||
        (expected === "failed"
          ? !artifactPath(issue.file)
          : issue.file !== undefined)
      ) {
        throw new Error();
      }
      if (issue.file !== undefined) {
        if (files.has(issue.file)) throw new Error();
        files.add(issue.file);
      }
      diagnostics.push({
        severity: "error",
        ruleId: issue.ruleId,
        message: issue.file ? `${message}: ${issue.file}` : message,
        ...(issue.file && { file: issue.file }),
        remediation,
      });
    }
    return { status, diagnostics };
  } catch {
    return { status: "error", diagnostics: [invalid] };
  }
}
