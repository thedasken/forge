import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { classifyBiome } from "./biome.ts";
import { type Check, resolveChecks } from "./config.ts";
import { execute } from "./process.ts";
import { aggregate, type CheckResult, type Status } from "./results.ts";
import { schedule } from "./scheduler.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const active = {
  profile: "fast",
  required: true,
  timeoutMs: 5_000,
  command: [process.execPath, "-e", ""] as const,
} satisfies Omit<Check, "id">;

test("validates the entire graph, even outside the requested selection", () => {
  const lint = { ...active, id: "lint" };
  for (const [invalid, message] of [
    [{ ...lint }, /Duplicate/],
    [{ ...active, id: "unknown", dependencies: ["missing"] }, /Unknown check/],
    [{ ...active, id: "cycle", dependencies: ["cycle"] }, /cycle/],
    [{ ...active, id: "bad-timeout", timeoutMs: 0 }, /Invalid command/],
    [
      { ...active, id: "bad-command", command: [""] as const },
      /Invalid command/,
    ],
    [
      { ...active, id: "bad-resource", resources: ["db", "db"] },
      /Invalid dependencies or resources/,
    ],
  ] as const) {
    assert.throws(
      () => resolveChecks([lint, invalid], "fast", ["lint"], 2),
      message,
    );
  }
  assert.throws(
    () =>
      resolveChecks(
        [
          lint,
          { ...active, id: "a", dependencies: ["b"] },
          { ...active, id: "b", dependencies: ["a"] },
        ],
        "fast",
        ["lint"],
        2,
      ),
    /cycle/,
  );
  assert.throws(() => resolveChecks([lint], "fast", [], 0), /concurrency/);
  assert.throws(
    () => resolveChecks([lint], "fast", ["other"], 2),
    /Unknown check/,
  );
});

test("resolves cumulative profiles and promotes targeted transitive prerequisites", () => {
  const checks: Check[] = [
    {
      ...active,
      id: "leaf",
      profile: "full",
      dependencies: ["middle", "base"],
    },
    { ...active, id: "middle", profile: "standard", dependencies: ["base"] },
    { ...active, id: "base", required: false },
    { ...active, id: "other" },
  ];
  const ids = (profile: "fast" | "standard" | "full") =>
    resolveChecks(checks, profile, [], 2).map(({ id }) => id);
  assert.deepEqual(ids("fast"), ["base", "other"]);
  assert.deepEqual(ids("standard"), ["base", "middle", "other"]);
  assert.deepEqual(ids("full"), ["base", "middle", "leaf", "other"]);
  assert.deepEqual(
    resolveChecks(checks, "fast", ["leaf", "middle", "leaf"], 2).map(
      ({ id, required }) => [id, required],
    ),
    [
      ["base", true],
      ["middle", true],
      ["leaf", true],
    ],
  );
});

test("blocks dependants and continues independent subprocesses", async () => {
  const argument = "$(echo shell-interpreted); *";
  const checks: Check[] = [
    {
      ...active,
      id: "bad",
      command: [process.execPath, "-e", "process.exit(7)"],
      classify: ({ exitCode }) => ({
        status: exitCode === 7 ? "failed" : "error",
        diagnostics: [],
      }),
    },
    { ...active, id: "dependent", dependencies: ["bad"] },
    {
      ...active,
      id: "independent",
      command: [
        process.execPath,
        "-e",
        "console.log(process.argv[1]); console.error('stderr')",
        argument,
      ],
      classify: ({ stdout, stderr }) => {
        assert.equal(stdout.trim(), argument);
        assert.equal(stderr.trim(), "stderr");
        return { status: "passed", diagnostics: [] };
      },
    },
    {
      ...active,
      id: "missing-command",
      command: ["forge-v01-no-such-command"],
    },
    {
      ...active,
      id: "unexpected",
      command: [process.execPath, "-e", "process.exit(1)"],
    },
    { id: "pending", profile: "fast", required: true, unavailable: "fixture" },
  ];
  const results = await schedule(
    resolveChecks(checks, "fast", [], 2),
    2,
    new AbortController().signal,
    execute,
  );
  assert.deepEqual(
    results.map(({ status }) => status),
    ["failed", "blocked", "passed", "error", "error", "skipped"],
  );
  assert.equal(results[0]?.exitCode, 7);
  assert.match(results[1]?.reason ?? "", /bad failed/);
  assert.match(results[3]?.reason ?? "", /ENOENT/);
  assert.equal(aggregate(results).exitCode, 2);
});

test("bounds concurrency and releases exclusive resources before launching a waiter", {
  timeout: 5_000,
}, async () => {
  const selected: Check[] = [
    { ...active, id: "a", resources: ["db"] },
    { ...active, id: "b", resources: ["db"] },
    { ...active, id: "c" },
    { ...active, id: "d", dependencies: ["a"] },
  ];
  const starts: string[] = [];
  const gates = new Map<string, () => void>();
  const started = new Map(
    selected.map(({ id }) => [id, Promise.withResolvers<void>()]),
  );
  const run = schedule(
    resolveChecks(selected, "fast", [], 2),
    2,
    new AbortController().signal,
    async ({ id }) => {
      const gate = Promise.withResolvers<void>();
      gates.set(id, gate.resolve);
      starts.push(id);
      started.get(id)?.resolve();
      await gate.promise;
      return { status: "passed", durationMs: 0, diagnostics: [] };
    },
  );
  assert.deepEqual(starts, ["a", "c"]);
  gates.get("c")?.();
  gates.get("a")?.();
  await started.get("d")?.promise;
  assert.deepEqual(starts, ["a", "c", "b", "d"]);
  gates.get("b")?.();
  gates.get("d")?.();
  assert.equal((await run).length, selected.length);
});

test("aggregates verdicts and applies interruption and error precedence", () => {
  const result = (status: Status, required = true): CheckResult => ({
    id: status,
    required,
    status,
    durationMs: 0,
    diagnostics: [],
    artifacts: [],
  });
  const matrix = [
    {
      checks: [result("passed"), result("skipped", false)],
      expected: ["passed", true, 0],
    },
    { checks: [result("failed")], expected: ["failed", true, 1] },
    {
      checks: [result("failed"), result("error", false)],
      expected: ["incomplete", true, 2],
    },
    {
      checks: [result("failed"), result("timeout")],
      expected: ["incomplete", false, 2],
    },
    {
      checks: [result("failed"), result("skipped")],
      expected: ["incomplete", false, 2],
    },
    {
      checks: [result("cancelled"), result("failed")],
      signal: "SIGINT",
      expected: ["incomplete", false, 130],
    },
    {
      checks: [result("cancelled")],
      signal: "SIGTERM",
      expected: ["incomplete", false, 2],
    },
  ] as const;
  for (const row of matrix) {
    const { status, complete, exitCode } = aggregate(
      row.checks,
      "signal" in row ? row.signal : undefined,
    );
    assert.deepEqual([status, complete, exitCode], row.expected);
  }
});

test("times out and tears down a subprocess", { timeout: 5_000 }, async () => {
  const result = await execute(
    {
      ...active,
      id: "slow",
      timeoutMs: 100,
      command: [process.execPath, "-e", "setInterval(() => {}, 1_000)"],
    },
    new AbortController().signal,
  );
  assert.equal(result.status, "timeout");
});

test("Biome requires a source verdict and classifies malformed/tool diagnostics as errors", () => {
  function verdict(category: string) {
    return classifyBiome({
      exitCode: 1,
      stderr: "",
      truncated: false,
      stdout: JSON.stringify({
        command: "check",
        summary: { errors: 1, diagnosticsNotPrinted: 0 },
        diagnostics: [{ severity: "error", category }],
      }),
    }).status;
  }
  assert.equal(verdict("lint/suspicious/noDebugger"), "failed");
  assert.equal(verdict("parse"), "failed");
  assert.equal(verdict("internalError/fs"), "error");
  assert.equal(
    classifyBiome({ exitCode: 1, stderr: "", stdout: "", truncated: false })
      .status,
    "error",
  );
});

test("CLI argument failures preserve a single JSON document", async () => {
  const { error, stdout } = await new Promise<{
    error: number | string | null | undefined;
    stdout: string;
  }>((resolve) => {
    execFile(
      process.execPath,
      [cli, "--json", "--check", "missing"],
      (error, stdout) => resolve({ error: error?.code, stdout }),
    );
  });
  assert.equal(error, 3);
  assert.equal(JSON.parse(stdout).exitCode, 3);
});

function fixtureCli(t: TestContext, checks: Check[], executor: string) {
  const cwd = mkdtempSync(join(tmpdir(), "forge-verification-review-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const engine = join(cwd, "engine");
  cpSync(fileURLToPath(new URL(".", import.meta.url)), engine, {
    recursive: true,
  });
  writeFileSync(
    join(engine, "checks.ts"),
    `export const createChecks = () => ${JSON.stringify(checks)};`,
  );
  writeFileSync(join(engine, "process.ts"), executor);
  return (...args: string[]) => {
    const { error, status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(engine, "cli.ts"), "--json", ...args],
      { cwd, encoding: "utf8", timeout: 5_000 },
    );
    assert.ifError(error);
    return { status, stderr, stdout, cwd };
  };
}

test("reports synchronous throws and rejected promises while releasing their resource", (t) => {
  const run = fixtureCli(
    t,
    [
      { ...active, id: "throws", resources: ["shared"] },
      { ...active, id: "rejects", resources: ["shared"] },
      { ...active, id: "waiter", resources: ["shared"] },
      { ...active, id: "after-throw", dependencies: ["throws"] },
      { ...active, id: "after-rejection", dependencies: ["rejects"] },
      { ...active, id: "independent" },
    ],
    `
    export function execute({ id }) {
      if (id === "throws") throw new Error("sync fixture");
      if (id === "rejects") return Promise.reject(new Error("async fixture"));
      return Promise.resolve({ status: "passed", durationMs: 0, diagnostics: [] });
    }
  `,
  );
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(
    [report.status, report.complete, report.exitCode],
    ["incomplete", false, 2],
  );
  assert.deepEqual(
    report.checks.map(({ status }: CheckResult) => status),
    ["error", "error", "passed", "blocked", "blocked", "passed"],
  );
  assert.match(report.checks[3].reason, /throws error/);
  assert.match(report.checks[4].reason, /rejects error/);
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        join(
          result.cwd,
          ".forge/verification/runs",
          report.runId,
          "report.json",
        ),
        "utf8",
      ),
    ),
    report,
  );
});

test("rejects optional-only profiles and preserves targeted and mixed selections", (t) => {
  const run = fixtureCli(
    t,
    [
      {
        id: "pending",
        profile: "fast",
        required: false,
        unavailable: "fixture",
      },
      { ...active, id: "mandatory", profile: "standard" },
    ],
    `
    export async function execute() {
      return { status: "passed", durationMs: 0, diagnostics: [] };
    }
  `,
  );
  const invalid = run("--profile", "fast");
  assert.equal(invalid.status, 3, invalid.stderr);
  const invalidReport = JSON.parse(invalid.stdout);
  assert.equal(invalidReport.exitCode, 3);
  assert.match(invalidReport.error, /at least one required check/);

  const targeted = run("--check", "pending");
  assert.equal(targeted.status, 2, targeted.stderr);
  const targetedReport = JSON.parse(targeted.stdout);
  assert.deepEqual(targetedReport.selection, { targets: ["pending"] });
  assert.equal(targetedReport.checks[0].required, true);
  assert.equal(targetedReport.checks[0].status, "skipped");

  const mixed = run("--profile", "standard");
  assert.equal(mixed.status, 0, mixed.stderr);
  const mixedReport = JSON.parse(mixed.stdout);
  assert.equal(mixedReport.checks[0].required, false);
  assert.equal(mixedReport.checks[0].status, "skipped");
  assert.equal(mixedReport.checks[1].status, "passed");
});

async function assertSignalTeardown(t: TestContext, doctor: boolean) {
  const cwd = mkdtempSync(join(tmpdir(), "forge-verification-"));
  const server = createServer();
  t.after(() => {
    server.close();
    rmSync(cwd, { force: true, recursive: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");

  // Exercise the real CLI and process runner with a controlled check catalog.
  const engine = join(cwd, "engine");
  cpSync(fileURLToPath(new URL(".", import.meta.url)), engine, {
    recursive: true,
  });
  writeFileSync(
    join(engine, "checks.ts"),
    `export const createChecks = () => [
      { id: "lint", profile: "fast", required: true, environment: ${doctor ? "true" : "undefined"}, command: [process.execPath, process.env.FORGE_FIXTURE], timeoutMs: 5_000 },
      { id: "unit", profile: "fast", required: true, environment: ${doctor ? "true" : "undefined"}, unavailable: "fixture" },
    ];`,
  );
  const fixture = fileURLToPath(
    new URL("./fixtures/process-tree.mjs", import.meta.url),
  );
  const connection = once(server, "connection");
  const controller = new AbortController();
  t.after(() => controller.abort());
  const child = spawn(
    process.execPath,
    [
      join(engine, "cli.ts"),
      "--json",
      ...(doctor
        ? ["--doctor", "--profile", "fast"]
        : ["--check", "lint", "--check", "unit"]),
      "--concurrency",
      "1",
    ],
    {
      cwd,
      env: {
        ...process.env,
        FORGE_FIXTURE: fixture,
        FORGE_FIXTURE_PORT: String(address.port),
      },
      stdio: ["ignore", "pipe", "inherit"],
      signal: controller.signal,
    },
  );
  const exited = once(child, "close");
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  const [socket] = await connection;
  t.after(() => socket.destroy());
  const killed = once(socket, "close");
  let markers = "";
  const ready = Promise.withResolvers<void>();
  socket.setEncoding("utf8").on("data", (chunk: string) => {
    markers += chunk;
    if (markers.includes("ready\n")) ready.resolve();
  });
  await ready.promise;
  assert(child.kill("SIGINT"));
  assert.deepEqual(await exited, [130, null]);
  await killed;
  assert.equal(markers, "ready\nTERM\n");
  const report = JSON.parse(stdout);
  assert.equal(report.mode, doctor ? "doctor" : undefined);
  assert.equal(report.exitCode, 130);
  assert.equal(report.interruption, "SIGINT");
  assert.equal(report.status, "incomplete");
  assert.equal(report.complete, false);
  assert.equal(report.checks[0].status, "cancelled");
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        join(cwd, ".forge/verification/runs", report.runId, "report.json"),
        "utf8",
      ),
    ),
    report,
  );
}

test(
  "real SIGINT writes a partial report and kills a TERM-resistant descendant with closed stdio",
  {
    timeout: 8_000,
  },
  (t) => assertSignalTeardown(t, false),
);

test(
  "Doctor writes its partial JSON report on SIGINT and exits 130",
  {
    timeout: 8_000,
  },
  (t) => assertSignalTeardown(t, true),
);

const scratchCheck = {
  ...active,
  id: "scratch-fixture",
  privateScratch: true,
  command: [
    process.execPath,
    "-e",
    'require("node:fs").writeFileSync(process.argv[1] + "/owned", "fixture");',
  ],
} as const satisfies Check;

test("scratch setup failure is generic for a non-contract check", async (t) => {
  t.mock.method(fs, "mkdtemp", async () => {
    throw new Error("PRIVATE_TEMP_SENTINEL");
  });
  const result = await execute(scratchCheck, new AbortController().signal);
  assert.equal(result.status, "error");
  assert.deepEqual(result.diagnostics, [
    {
      severity: "error",
      message: "Could not create a private temporary directory.",
      remediation:
        "Select a writable temporary directory outside the project with sufficient space.",
    },
  ]);
});

test("scratch duration includes preparation and cleanup beyond the worker deadline", async (t) => {
  const { mkdtemp, rm } = fs;
  let path: string | undefined;
  let cleanupMs = 0;
  let preparedAt = 0;
  t.mock.method(fs, "mkdtemp", async (prefix: string) => {
    await delay(100);
    preparedAt = performance.now();
    return mkdtemp(prefix);
  });
  t.mock.method(
    fs,
    "rm",
    async (scratch: string, options: Parameters<typeof rm>[1]) => {
      path = scratch;
      const started = performance.now();
      await delay(1_100);
      await rm(scratch, options);
      cleanupMs = performance.now() - started;
    },
  );
  const started = performance.now();
  const result = await execute(
    { ...scratchCheck, timeoutMs: 1_000 },
    new AbortController().signal,
  );
  assert.equal(result.status, "passed");
  assert(result.durationMs >= Math.floor(preparedAt - started + cleanupMs));
  assert(path);
  await assert.rejects(fs.access(path), { code: "ENOENT" });
});

test("scratch cleanup failure stays actionable with or without interruption", async (t) => {
  const { rm } = fs;
  for (const interrupted of [false, true]) {
    const controller = new AbortController();
    const mocked = t.mock.method(fs, "rm", async (scratch: string) => {
      t.after(() => rm(scratch, { recursive: true, force: true }));
      assert.equal(
        await fs.readFile(join(scratch, "owned"), "utf8"),
        "fixture",
      );
      if (interrupted) controller.abort();
      throw new Error("PRIVATE_TEMP_SENTINEL");
    });
    try {
      const [result] = await schedule(
        [scratchCheck],
        1,
        controller.signal,
        execute,
      );
      assert(result);
      assert.equal(result.status, interrupted ? "cancelled" : "error");
      assert.equal(result.reason, interrupted ? "Run interrupted" : undefined);
      assert.equal(result.exitCode, 0);
      assert.equal(result.diagnostics.length, 1);
      const [diagnostic] = result.diagnostics;
      assert.match(
        diagnostic?.message ?? "",
        /remove private temporary directory forge-check-/,
      );
      assert.match(diagnostic?.remediation ?? "", /Check permissions/);
      assert.doesNotMatch(
        JSON.stringify(result),
        /PRIVATE_TEMP_SENTINEL|CONTRACT/,
      );
      const report = aggregate([result], interrupted ? "SIGINT" : undefined);
      assert.equal(report.status, "incomplete");
      assert.equal(report.complete, false);
      assert.equal(report.exitCode, interrupted ? 130 : 2);
    } finally {
      mocked.mock.restore();
    }
  }
});
