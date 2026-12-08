import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Profile } from "./config.ts";
import type { CheckResult } from "./results.ts";
import { aggregate } from "./results.ts";

export type Selection = { profile: Profile } | { targets: string[] };

export function reportRun({
  runId,
  selection,
  doctor,
  startedAt,
  durationMs,
  checks,
  interruption,
  json,
  persistReport = true,
}: {
  runId: string;
  selection: Selection;
  doctor: boolean;
  startedAt: string;
  durationMs: number;
  checks: CheckResult[];
  interruption: NodeJS.Signals | undefined;
  json: boolean;
  persistReport?: boolean;
}) {
  const report = {
    schemaVersion: 1,
    runId,
    ...(doctor && { mode: "doctor" as const }),
    selection,
    startedAt,
    durationMs,
    ...aggregate(checks, interruption),
    ...(interruption && { interruption }),
    checks,
  };
  const path = join(".forge", "verification", "runs", runId);
  let serialized = JSON.stringify(report, null, 2);
  try {
    if (persistReport) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "report.json"), `${serialized}\n`, {
        flag: "wx",
      });
    }
  } catch {
    const reason = `Could not write ${join(path, "report.json")}`;
    console.error(reason);
    report.status = "incomplete";
    report.complete = false;
    if (report.exitCode !== 130) report.exitCode = 2;
    serialized = JSON.stringify({ ...report, reason }, null, 2);
  }
  if (json) console.log(serialized);
  else {
    const scope =
      "profile" in selection
        ? `${selection.profile} profile`
        : `targeted checks (${selection.targets.join(", ")})`;
    console.log(
      `${doctor ? "Doctor environment checks for " : ""}${scope}: ${report.status} (exit ${report.exitCode}, run ${runId})`,
    );
  }
  return report.exitCode;
}
