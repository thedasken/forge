import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyArchitecture } from "./architecture-result.ts";
import { createChecks } from "./checks.ts";
import { type Output, resolveChecks } from "./config.ts";
import { execute } from "./process.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

function output(
  result: unknown,
  exitCode: number,
  extra: Partial<Output> = {},
): Output {
  return {
    exitCode,
    stdout: JSON.stringify(result),
    stderr: "",
    truncated: false,
    ...extra,
  };
}
const base = {
  schemaVersion: 1,
  status: "passed",
  violations: [],
  omitted: 0,
  issues: [],
  warnings: [],
  applied: [],
  stale: [],
};
const violation = {
  ruleId: "ARCH-05",
  from: "apps/api/src/modules/a/infrastructure/x.ts",
  to: "apps/api/src/modules/b/application/y.ts",
  line: 3,
  message: "Private import.",
  remediation: "Use the public index.",
  sourceLayer: "infrastructure:a",
  targetLayer: "application:b",
};

test("classifies a complete passing result and shows applied exceptions", () => {
  const verdict = classifyArchitecture(
    output(
      {
        ...base,
        applied: [
          {
            ruleId: "ARCH-09",
            from: "a.ts",
            to: "b.ts",
            reason: "Approved fixture access.",
            reference: "ARCHITECTURE.md#architecture-exceptions",
          },
        ],
        warnings: [
          {
            ruleId: "ARCH-DYNAMIC-UNSUPPORTED",
            file: "a.ts",
            line: 2,
            message: "Not analysed.",
          },
        ],
      },
      0,
    ),
  );
  assert.equal(verdict.status, "passed");
  assert.deepEqual(
    verdict.diagnostics.map((d) => d.severity),
    ["warning", "info"],
  );
});

test("a confirmed violation fails with a stable rule, location and remediation", () => {
  const verdict = classifyArchitecture(
    output({ ...base, status: "failed", violations: [violation] }, 1),
  );
  assert.equal(verdict.status, "failed");
  assert.equal(verdict.diagnostics[0]?.ruleId, "ARCH-05");
  assert.equal(verdict.diagnostics[0]?.file, violation.from);
  assert.equal(verdict.diagnostics[0]?.line, 3);
  assert.match(
    verdict.diagnostics[0]?.message ?? "",
    /infrastructure:a -> application:b/,
  );
  const stale = classifyArchitecture(
    output(
      {
        ...base,
        status: "failed",
        stale: [
          {
            ruleId: "ARCH-09",
            from: "a.ts",
            to: "b.ts",
            reason: "x",
            reference: "y",
          },
        ],
      },
      1,
    ),
  );
  assert.equal(stale.status, "failed");
  assert.equal(stale.diagnostics[0]?.ruleId, "ARCH-EXCEPTION-STALE");
});

test("an approved dynamic dependency stays a visible warning and an applied approval", () => {
  const verdict = classifyArchitecture(
    output(
      {
        ...base,
        applied: [
          {
            ruleId: "ARCH-DYNAMIC",
            from: "a.ts",
            to: "dynamic:import:0123456789ab",
            reason: "Locale catalogues are loaded by name.",
            reference: "ARCHITECTURE.md#architecture-exceptions",
          },
        ],
        warnings: [
          {
            ruleId: "ARCH-DYNAMIC-UNSUPPORTED",
            file: "a.ts",
            line: 2,
            message: "Approved dynamic dependency stays unanalysed.",
          },
        ],
      },
      0,
    ),
  );
  assert.equal(verdict.status, "passed");
  assert.deepEqual(
    verdict.diagnostics.map((d) => [d.severity, d.ruleId]),
    [
      ["warning", "ARCH-DYNAMIC-UNSUPPORTED"],
      ["info", "ARCH-EXCEPTION-APPLIED"],
    ],
  );
});

test("analyzer and configuration failures are incomplete, never passed or failed", () => {
  for (const ruleId of [
    "ARCH-GRAPH-INCOMPLETE",
    "ARCH-PARSER-INCOMPATIBLE",
    "ARCH-ANALYSIS-ERROR",
    "ARCH-RESOLUTION-ERROR",
    "ARCH-DYNAMIC-UNANALYZED",
    "ARCH-EXCEPTION-INVALID",
  ]) {
    const verdict = classifyArchitecture(
      output(
        { ...base, status: "error", issues: [{ ruleId, message: "Failed." }] },
        2,
      ),
    );
    assert.equal(verdict.status, "error", ruleId);
    assert.equal(verdict.diagnostics[0]?.ruleId, ruleId);
  }
});

test("inconsistent, unknown, truncated or noisy worker output is an error", () => {
  const cases: Output[] = [
    output({ ...base }, 1), // exit and status disagree
    output({ ...base, status: "failed" }, 1), // failed without findings
    output({ ...base, violations: [violation] }, 0), // passed with violations
    output({ ...base, status: "error" }, 2), // error without issue
    output(
      {
        ...base,
        status: "failed",
        issues: [{ ruleId: "ARCH-ANALYSIS-ERROR", message: "x" }],
        violations: [violation],
      },
      1,
    ),
    output(
      {
        ...base,
        status: "failed",
        violations: [{ ...violation, ruleId: "ARCH-14" }],
      },
      1,
    ),
    output(
      {
        ...base,
        status: "failed",
        violations: [{ ...violation, from: "/etc/passwd" }],
      },
      1,
    ),
    output(
      {
        ...base,
        status: "failed",
        violations: [{ ...violation, from: "../x.ts" }],
      },
      1,
    ),
    output(
      { ...base, status: "failed", omitted: -1, violations: [violation] },
      1,
    ),
    output({ ...base, schemaVersion: 2 }, 0),
    output({ ...base }, 0, { truncated: true }),
    output({ ...base }, 0, { stderr: "warning" }),
    output({ ...base }, 3),
    {
      exitCode: 0,
      stdout: '{"schemaVersion":1,',
      stderr: "",
      truncated: false,
    },
    { exitCode: 0, stdout: "", stderr: "", truncated: false },
  ];
  for (const [index, entry] of cases.entries()) {
    const verdict = classifyArchitecture(entry);
    assert.equal(verdict.status, "error", `case ${index}`);
    assert.equal(verdict.diagnostics[0]?.ruleId, "ARCH-ANALYSIS-ERROR");
  }
});

test("omitted violations keep the verdict failing and are visible", () => {
  const verdict = classifyArchitecture(
    output(
      { ...base, status: "failed", omitted: 3, violations: [violation] },
      1,
    ),
  );
  assert.equal(verdict.status, "failed");
  assert.ok(
    verdict.diagnostics.some((d) => /3 further violations/.test(d.message)),
  );
});

test("architecture is mandatory in every profile and needs only workspace prerequisites", () => {
  const checks = createChecks();
  const check = checks.find((entry) => entry.id === "architecture");
  assert.ok(check && check.unavailable === undefined);
  assert.equal(check.required, true);
  assert.equal(check.profile, "fast");
  assert.equal(check.timeoutMs, 30_000);
  for (const profile of ["fast", "standard", "full"] as const) {
    const selected = resolveChecks(checks, profile, [], 2);
    assert.ok(
      selected.some((entry) => entry.id === "architecture" && entry.required),
      profile,
    );
  }
  const targeted = resolveChecks(checks, "standard", ["architecture"], 2).map(
    (entry) => entry.id,
  );
  assert.deepEqual(targeted.sort(), [
    "architecture",
    "env-dependencies",
    "env-lockfile",
    "env-node",
    "env-pnpm",
    "env-workspaces",
  ]);
});

function run(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("native and engine architecture verification agree without Docker or PostgreSQL", () => {
  const scratch = mkdtempSync(join(tmpdir(), "forge-architecture-engine-"));
  try {
    mkdirSync(join(scratch, "bin"));
    writeFileSync(
      join(scratch, "bin", "docker"),
      "#!/bin/sh\necho simulated Docker failure >&2\nexit 127\n",
    );
    chmodSync(join(scratch, "bin", "docker"), 0o755);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${join(scratch, "bin")}${delimiter}${process.env.PATH ?? ""}`,
    };
    delete env.DATABASE_URL;
    const engine = run(
      ["tooling/verification/cli.ts", "--check", "architecture", "--json"],
      env,
    );
    const native = run(["tooling/check-architecture.mjs", "--json"], env);
    assert.equal(engine.code, 0, engine.stderr);
    assert.equal(native.code, 0, native.stderr);
    const documents = [JSON.parse(engine.stdout), JSON.parse(native.stdout)];
    for (const document of documents) {
      assert.equal(document.status, "passed");
      assert.deepEqual(
        document.checks.map((entry: { id: string }) => entry.id),
        [
          "env-node",
          "env-pnpm",
          "env-workspaces",
          "env-lockfile",
          "env-dependencies",
          "architecture",
        ],
      );
    }
    const verdicts = documents.map((document) => {
      const entry = document.checks.find(
        (check: { id: string }) => check.id === "architecture",
      );
      return { status: entry.status, diagnostics: entry.diagnostics };
    });
    assert.deepEqual(verdicts[0], verdicts[1]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the architecture worker keeps the engine's timeout and interruption semantics", {
  timeout: 20_000,
}, async () => {
  const check = createChecks().find((entry) => entry.id === "architecture");
  assert.ok(check && check.unavailable === undefined);
  const timedOut = await execute(
    { ...check, timeoutMs: 20 },
    new AbortController().signal,
  );
  assert.equal(timedOut.status, "timeout");
  const controller = new AbortController();
  const pending = execute(check, controller.signal);
  controller.abort();
  const interrupted = await pending;
  assert.ok(
    ["cancelled", "error"].includes(interrupted.status),
    interrupted.status,
  );
  assert.notEqual(interrupted.status, "passed");
});
