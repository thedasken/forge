import type { Diagnostic } from "./config.ts";

export const statuses = [
  "passed",
  "failed",
  "error",
  "timeout",
  "blocked",
  "skipped",
  "cancelled",
] as const;
export type Status = (typeof statuses)[number];

export interface CheckResult {
  id: string;
  required: boolean;
  status: Status;
  durationMs: number;
  exitCode?: number;
  diagnostics: Diagnostic[];
  artifacts: string[];
  reason?: string;
}

export function aggregate(
  checks: readonly CheckResult[],
  interruption?: NodeJS.Signals,
) {
  const summary = {
    passed: 0,
    failed: 0,
    error: 0,
    timeout: 0,
    blocked: 0,
    skipped: 0,
    cancelled: 0,
  };
  for (const check of checks) summary[check.status]++;
  const complete = checks.every(
    (check) =>
      !check.required || check.status === "passed" || check.status === "failed",
  );
  if (
    interruption ||
    !complete ||
    summary.error ||
    summary.timeout ||
    summary.cancelled
  ) {
    return {
      status: "incomplete" as const,
      complete,
      exitCode: interruption === "SIGINT" ? 130 : 2,
      summary,
    };
  }
  if (summary.failed)
    return { status: "failed" as const, complete, exitCode: 1, summary };
  return { status: "passed" as const, complete, exitCode: 0, summary };
}
