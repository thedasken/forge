import type { Check, Output } from "./config.ts";
import type { CheckResult } from "./results.ts";

type Outcome = Pick<
  CheckResult,
  "status" | "durationMs" | "diagnostics" | "reason" | "exitCode"
>;
export type Execute = (
  check: Extract<Check, { command: readonly string[] }>,
  signal: AbortSignal,
) => Promise<Outcome & { output?: Pick<Output, "stdout" | "stderr"> }>;

export async function schedule(
  selected: readonly Check[],
  concurrency: number,
  signal: AbortSignal,
  execute: Execute,
  onResult: (
    result: CheckResult,
    output?: Pick<Output, "stdout" | "stderr">,
  ) => void = () => {},
): Promise<CheckResult[]> {
  const pending = new Set(selected);
  const running = new Map<string, Promise<void>>();
  const results = new Map<string, CheckResult>();
  const resources = new Set<string>();

  function record(
    check: Check,
    outcome: Outcome,
    output?: Pick<Output, "stdout" | "stderr">,
  ) {
    const result = {
      id: check.id,
      required: check.required,
      artifacts: [],
      ...outcome,
    };
    results.set(check.id, result);
    onResult(result, output);
  }

  while (pending.size || running.size) {
    for (const check of pending) {
      const dependencies = (check.dependencies ?? []).map((id) =>
        results.get(id),
      );
      const blocker = dependencies.find(
        (result) => result && result.status !== "passed",
      );
      if (signal.aborted) {
        record(check, {
          status: "cancelled",
          durationMs: 0,
          diagnostics: [],
          reason: "Run interrupted",
        });
      } else if (blocker) {
        record(check, {
          status: "blocked",
          durationMs: 0,
          diagnostics: [],
          reason: `Prerequisite ${blocker.id} ${blocker.status}`,
        });
      } else if (dependencies.includes(undefined)) {
        continue;
      } else if (check.unavailable !== undefined) {
        record(check, {
          status: "skipped",
          durationMs: 0,
          diagnostics: [],
          reason: check.unavailable,
        });
      } else {
        const needed = check.resources ?? [];
        if (
          running.size >= concurrency ||
          needed.some((resource) => resources.has(resource))
        )
          continue;
        for (const resource of needed) resources.add(resource);
        const started = performance.now();
        const task = (async () => {
          let execution: Awaited<ReturnType<Execute>>;
          try {
            execution = await execute(check, signal);
          } catch {
            record(check, {
              status: "error",
              durationMs: Math.round(performance.now() - started),
              diagnostics: [],
              reason: "Executor failed unexpectedly",
            });
            return;
          }
          const { output, ...outcome } = execution;
          record(check, outcome, output);
        })().finally(() => {
          for (const resource of needed) resources.delete(resource);
          running.delete(check.id);
        });
        running.set(check.id, task);
      }
      pending.delete(check);
    }
    if (running.size) await Promise.race(running.values());
  }

  return selected.map((check) => {
    const result = results.get(check.id);
    if (!result) throw new Error(`Missing scheduled result: ${check.id}`);
    return result;
  });
}
