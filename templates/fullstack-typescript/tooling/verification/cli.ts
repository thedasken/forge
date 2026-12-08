import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { createChecks } from "./checks.ts";
import { type Profile, profiles, resolveChecks } from "./config.ts";
import { execute } from "./process.ts";
import { reportRun } from "./reporter.ts";
import { schedule } from "./scheduler.ts";

function argumentsFor(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      doctor: { type: "boolean" },
      profile: { type: "string", multiple: true },
      check: { type: "string", multiple: true },
      concurrency: { type: "string", multiple: true },
      list: { type: "boolean" },
      json: { type: "boolean" },
      verbose: { type: "boolean" },
    },
  });
  const targets = [...new Set(values.check ?? [])];
  const profile = values.profile?.[0] ?? "standard";
  const concurrency = values.concurrency?.[0] ?? "2";
  if (
    (values.profile?.length ?? 0) > 1 ||
    (values.concurrency?.length ?? 0) > 1 ||
    !profiles.includes(profile as Profile) ||
    !/^[1-9][0-9]*$/.test(concurrency)
  ) {
    throw new Error(
      "Use one valid --profile and one positive integer --concurrency.",
    );
  }
  if (values.doctor && (targets.length || values.list))
    throw new Error("Doctor accepts profile selection only.");
  if (targets.length && values.profile)
    throw new Error("Use --check or --profile for selection.");
  if (
    values.list &&
    (targets.length || values.profile || values.concurrency || values.verbose)
  ) {
    throw new Error("--list accepts only --json.");
  }
  return {
    ...values,
    profile: profile as Profile,
    targets,
    concurrency: Number(concurrency),
  };
}

export async function main(
  args: string[],
  native?: "contracts" | "architecture" | true,
) {
  const nativeCheck = native === true ? "contracts" : native;
  let options: ReturnType<typeof argumentsFor>;
  let selected: ReturnType<typeof resolveChecks>;
  try {
    if (
      nativeCheck &&
      args.some((arg) => arg !== "--json" && arg !== "--verbose")
    ) {
      throw new Error(
        `${nativeCheck}:check accepts only --json and --verbose.`,
      );
    }
    options = argumentsFor(
      nativeCheck ? ["--check", nativeCheck, ...args] : args,
    );
    selected = resolveChecks(
      createChecks(),
      options.list ? "full" : options.profile,
      options.targets,
      options.concurrency,
      options.doctor,
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Invalid verification configuration.";
    console.error(message);
    if (args.includes("--json"))
      console.log(
        JSON.stringify({
          schemaVersion: 1,
          ...(args.includes("--doctor") && { mode: "doctor" }),
          error: message,
          exitCode: 3,
        }),
      );
    return 3;
  }

  if (options.list) {
    const entries = selected.map(({ id, profile, required, unavailable }) => ({
      id,
      profile,
      required,
      available: unavailable === undefined,
      ...(unavailable && { reason: unavailable }),
    }));
    if (options.json) console.log(JSON.stringify(entries));
    else
      for (const entry of entries) {
        console.log(
          `${entry.id} (${entry.profile}, ${entry.required ? "required" : "optional"})${entry.reason ? ` — ${entry.reason}` : ""}`,
        );
      }
    return 0;
  }

  if (process.platform === "win32") {
    const message = "Verification requires POSIX process groups.";
    console.error(message);
    if (options.json)
      console.log(
        JSON.stringify({
          schemaVersion: 1,
          ...(args.includes("--doctor") && { mode: "doctor" }),
          error: message,
          exitCode: 3,
        }),
      );
    return 3;
  }

  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const selection = options.targets.length
    ? { targets: options.targets }
    : { profile: options.profile };
  const controller = new AbortController();
  let interruption: NodeJS.Signals | undefined;
  function interrupt(signal: NodeJS.Signals) {
    if (signal === "SIGINT" || !interruption) interruption = signal;
    controller.abort();
  }
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const results = await schedule(
      selected,
      options.concurrency,
      controller.signal,
      execute,
      (result, output) => {
        if (!options.json || options.verbose) {
          console.error(
            `${result.id}: ${result.status}${result.reason ? ` (${result.reason})` : ""}`,
          );
        }
        if (options.verbose && output) {
          if (output.stdout) process.stderr.write(output.stdout);
          if (output.stderr) process.stderr.write(output.stderr);
        }
        if ((!options.json || options.verbose) && !output) {
          for (const {
            message,
            expected,
            observed,
            source,
            remediation,
          } of result.diagnostics) {
            console.error(
              [
                message,
                expected && `Expected ${expected}`,
                observed && `Observed ${observed}`,
                source && `Source ${source}`,
                remediation,
              ]
                .filter(Boolean)
                .join(" — "),
            );
          }
        } else if (!options.json && !options.verbose) {
          for (const diagnostic of result.diagnostics)
            console.error(diagnostic.message);
        }
      },
    );
    return reportRun({
      runId,
      selection,
      doctor: options.doctor ?? false,
      startedAt,
      durationMs: Math.round(performance.now() - started),
      checks: results,
      interruption,
      json: options.json ?? false,
      persistReport: !nativeCheck,
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
