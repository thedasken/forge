import type { Diagnostic, Output, Verdict } from "./config.ts";

export function classifyBiome(output: Output): Verdict {
  const error: Verdict = {
    status: "error",
    diagnostics: [
      {
        severity: "error",
        message: "Biome did not return a usable check verdict.",
      },
    ],
  };
  if (output.truncated || (output.exitCode !== 0 && output.exitCode !== 1))
    return error;
  try {
    const report: unknown = JSON.parse(output.stdout);
    if (
      !report ||
      typeof report !== "object" ||
      !("command" in report) ||
      report.command !== "check" ||
      !("summary" in report) ||
      !report.summary ||
      typeof report.summary !== "object" ||
      !("errors" in report.summary) ||
      !("diagnosticsNotPrinted" in report.summary) ||
      report.summary.diagnosticsNotPrinted !== 0 ||
      !("diagnostics" in report) ||
      !Array.isArray(report.diagnostics)
    )
      return error;

    const diagnostics: Diagnostic[] = [];
    for (const entry of report.diagnostics as unknown[]) {
      if (!entry || typeof entry !== "object" || !("severity" in entry))
        return error;
      if (
        entry.severity === "warning" ||
        entry.severity === "information" ||
        entry.severity === "hint"
      )
        continue;
      if (
        entry.severity !== "error" ||
        !("category" in entry) ||
        typeof entry.category !== "string" ||
        !/^(?:lint\/|assist\/|format$|parse$)/.test(entry.category)
      )
        return error;
      diagnostics.push({
        severity: "error",
        ruleId: entry.category,
        message:
          "Biome reported a source violation. Run pnpm lint for details.",
      });
    }
    if (
      report.summary.errors !== diagnostics.length ||
      (output.exitCode === 1) !== diagnostics.length > 0
    )
      return error;
    return { status: output.exitCode === 0 ? "passed" : "failed", diagnostics };
  } catch {
    return error;
  }
}
