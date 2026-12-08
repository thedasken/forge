import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Profile } from "./config.ts";
import type { CheckResult } from "./results.ts";
import { aggregate } from "./results.ts";

export type Selection = { profile: Profile } | { targets: string[] };

export function reportRun({
  runId,
  selection,
  startedAt,
  durationMs,
  checks,
  interruption,
  json,
}: {
  runId: string;
  selection: Selection;
  startedAt: string;
  durationMs: number;
  checks: CheckResult[];
  interruption: NodeJS.Signals | undefined;
  json: boolean;
}) {
  const report = {
    schemaVersion: 1,
    runId,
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
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "report.json"), `${serialized}\n`, { flag: "wx" });
  } catch {
    const reason = `Could not write ${join(path, "report.json")}`;
    console.error(reason);
    report.status = "incomplete";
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
      `${scope}: ${report.status} (exit ${report.exitCode}, run ${runId})`,
    );
  }
  return report.exitCode;
}
