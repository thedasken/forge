import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Output, Verdict } from "./config.ts";
import type { Execute } from "./scheduler.ts";

const outputLimit = 1024 * 1024;
const terminationGraceMs = 500;
const killDrainMs = 500;

function capture() {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    add(chunk: Buffer) {
      const remaining = outputLimit - size;
      if (chunk.length > remaining) truncated = true;
      if (remaining > 0) {
        const kept = chunk.subarray(0, remaining);
        chunks.push(kept);
        size += kept.length;
      }
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => truncated,
  };
}

function defaultVerdict({ exitCode }: Output): Verdict {
  if (exitCode === 0) return { status: "passed", diagnostics: [] };
  return {
    status: "error",
    diagnostics: [
      { severity: "error", message: `Unexpected exit code ${exitCode}` },
    ],
  };
}

const run: Execute = (check, signal) =>
  new Promise((resolve) => {
    const started = performance.now();
    const [file, ...args] = check.command;
    const stdout = capture();
    const stderr = capture();
    const child = spawn(file, args, {
      detached: true,
      ...(file === "pnpm" && {
        env: {
          ...process.env,
          COREPACK_ENABLE_NETWORK: "0",
          COREPACK_ENABLE_AUTO_PIN: "0",
          PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: "false",
          npm_config_manage_package_manager_versions: "false",
          PNPM_CONFIG_PM_ON_FAIL: "ignore",
          PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
          PNPM_CONFIG_OFFLINE: "true",
          npm_config_offline: "true",
        },
      }),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let closed = false;
    let finished = false;
    let exitCode: number | null = null;
    let stopped: "cancelled" | "timeout" | "error" | undefined;
    let reason: string | undefined;
    let launchFailed = false;
    let escalation: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;

    function signalGroup(kind: NodeJS.Signals | 0) {
      if (child.pid === undefined) return false;
      try {
        process.kill(-child.pid, kind);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          reason = `Process group signal failed (${kind}).`;
          stopped ??= "error";
        }
        return false;
      }
    }

    function finish(
      verdict: Verdict | { status: "cancelled" | "timeout"; diagnostics: [] },
    ) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearTimeout(escalation);
      clearTimeout(drain);
      signal.removeEventListener("abort", cancel);
      const output = { stdout: stdout.text(), stderr: stderr.text() };
      resolve({
        ...verdict,
        durationMs: Math.round(performance.now() - started),
        ...(exitCode !== null && { exitCode }),
        ...(reason !== undefined && { reason }),
        ...(!check.environment && !check.privateScratch && { output }),
      });
    }

    function finishStopped() {
      if (!stopped) return;
      finish(
        stopped === "error"
          ? {
              status: stopped,
              diagnostics:
                launchFailed && check.launchFailure
                  ? [check.launchFailure]
                  : [],
            }
          : { status: stopped, diagnostics: [] },
      );
    }

    function stop(status: NonNullable<typeof stopped>, message: string) {
      if (stopped) return;
      stopped = status;
      reason = message;
      if (!signalGroup("SIGTERM") && closed) {
        finishStopped();
        return;
      }
      escalation = setTimeout(() => {
        signalGroup("SIGKILL");
        if (closed) {
          finishStopped();
          return;
        }
        drain = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          child.unref();
          finishStopped();
        }, killDrainMs);
      }, terminationGraceMs);
    }

    function cancel() {
      stop("cancelled", "Run interrupted");
    }

    const deadline = setTimeout(
      () => stop("timeout", `Command exceeded ${check.timeoutMs} ms`),
      check.timeoutMs,
    );
    child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      launchFailed = true;
      stop(
        "error",
        `Could not execute ${check.id} (${error.code ?? "unknown error"}).`,
      );
    });
    child.on("close", (code, terminatingSignal) => {
      if (finished) return;
      closed = true;
      exitCode = code;
      if (stopped) {
        if (!signalGroup(0) || drain !== undefined) finishStopped();
        return;
      }
      if (signalGroup(0)) {
        stop("error", "Command left a running process group.");
        return;
      }
      if (stopped) {
        finishStopped();
        return;
      }
      if (code === null) {
        reason = `Command terminated by ${terminatingSignal ?? "unknown signal"}`;
        finish({ status: "error", diagnostics: [] });
        return;
      }
      const output: Output = {
        exitCode: code,
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated: stdout.truncated() || stderr.truncated(),
      };
      try {
        finish((check.classify ?? defaultVerdict)(output));
      } catch {
        reason = "Check result classifier threw an error.";
        finish({ status: "error", diagnostics: [] });
      }
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });

export const execute: Execute = async (check, signal) => {
  if (!check.privateScratch) return run(check, signal);
  const started = performance.now();
  const duration = () => Math.round(performance.now() - started);
  let scratch: string;
  try {
    const parent = await fs.realpath(tmpdir());
    const fromProject = relative(await fs.realpath(process.cwd()), parent);
    if (
      !isAbsolute(fromProject) &&
      fromProject !== ".." &&
      !fromProject.startsWith(`..${sep}`)
    ) {
      throw new Error();
    }
    scratch = await fs.mkdtemp(join(parent, "forge-check-"));
  } catch {
    return {
      status: signal.aborted ? "cancelled" : "error",
      durationMs: duration(),
      ...(signal.aborted && { reason: "Run interrupted" }),
      diagnostics: [
        check.privateScratch === true
          ? {
              severity: "error",
              message: "Could not create a private temporary directory.",
              remediation:
                "Select a writable temporary directory outside the project with sufficient space.",
            }
          : check.privateScratch.prepareFailure,
      ],
    };
  }
  let outcome: Awaited<ReturnType<Execute>>;
  try {
    outcome = signal.aborted
      ? { status: "cancelled", diagnostics: [], durationMs: 0 }
      : await run({ ...check, command: [...check.command, scratch] }, signal);
  } catch {
    outcome = {
      status: "error",
      durationMs: 0,
      diagnostics: [],
      reason: "Executor failed unexpectedly",
    };
  }
  // The worker deadline ends when run settles, before directory removal.
  try {
    await fs.rm(scratch, { recursive: true, force: true });
  } catch {
    outcome.status = "error";
    outcome.diagnostics = [
      ...outcome.diagnostics,
      {
        severity: "error",
        message: `Could not remove private temporary directory ${basename(scratch)}.`,
        remediation:
          "Check permissions and remove that directory from the temporary location used by this run.",
      },
    ];
  }
  if (signal.aborted) {
    outcome.status = "cancelled";
    if (outcome.reason !== "Run interrupted") {
      outcome.reason = outcome.reason
        ? `${outcome.reason} Run interrupted`
        : "Run interrupted";
    }
  }
  return { ...outcome, durationMs: duration() };
};
