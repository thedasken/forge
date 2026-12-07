import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { on, once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { onTestFinished, test, vi } from "vitest";
import { loadConfig } from "./platform/config.js";
import { startServer } from "./server.js";

const config = loadConfig({ PORT: "0", LOG_LEVEL: "silent" });

test.each(["PORT", "SHUTDOWN_TIMEOUT_MS"])(
  "invalid %s exits with status 1",
  async (field) => {
    const child = launch({ [field]: "invalid" });
    const errors = child.stderr.toArray();
    assert.deepEqual(await once(child, "close"), [1, null]);
    assert.equal(
      (await errors).join("").trim(),
      `Invalid API configuration (${field})`,
    );
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`the entry point listens, logs JSON and shuts down on ${signal}`, {
    timeout: 5000,
  }, async ({ onTestFinished }) => {
    const child = launch();
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    const exit = once(child, "close");
    const logs = createInterface({ input: child.stdout });
    const [line] = await once(logs, "line");
    const log: unknown = JSON.parse(line);
    assert.ok(
      log &&
        typeof log === "object" &&
        "msg" in log &&
        typeof log.msg === "string",
    );
    assert.match(log.msg, /^Server listening at http:\/\/127\.0\.0\.1:\d+$/);
    const address = log.msg.slice("Server listening at ".length);
    const response = await fetch(`${address}/api/health/live`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    assert.ok(child.kill(signal));
    assert.deepEqual(await exit, [0, null]);
  });
}

test("shutdown drains an in-flight request before releasing resources", {
  timeout: 5000,
}, async ({ onTestFinished }) => {
  const probeStarted = Promise.withResolvers<void>();
  const probe = Promise.withResolvers<boolean>();
  const closeResources = vi.fn(async () => {});
  const app = await startServer(config, {
    async checkReadiness() {
      probeStarted.resolve();
      return probe.promise;
    },
    closeResources,
  });
  onTestFinished(async () => {
    probe.resolve(true);
    await app.close();
  });
  const response = fetch(`${app.listeningOrigin}/api/health/ready`);
  await probeStarted.promise;
  const closed = app.close();
  assert.equal(closeResources.mock.calls.length, 0);
  probe.resolve(true);
  assert.equal((await response).status, 200);
  await closed;
  await app.close();
  assert.equal(closeResources.mock.calls.length, 1);
});

test("a listen failure releases resources and removes signal handlers", async ({
  onTestFinished,
}) => {
  const existing = await startServer(config, {
    checkReadiness: async () => true,
  });
  onTestFinished(() => existing.close());
  const address = existing.server.address();
  assert.ok(address && typeof address === "object");
  const signalHandlers = process.listeners("SIGTERM");
  const closeResources = vi.fn(async () => {});

  await assert.rejects(
    startServer(
      { ...config, PORT: address.port },
      {
        checkReadiness: async () => true,
        closeResources,
      },
    ),
    { code: "EADDRINUSE" },
  );

  assert.equal(closeResources.mock.calls.length, 1);
  assert.deepEqual(process.listeners("SIGTERM"), signalHandlers);
});

function launch(overrides: NodeJS.ProcessEnv = {}) {
  return spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./server.ts", import.meta.url))],
    {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        LOG_LEVEL: "info",
        SHUTDOWN_TIMEOUT_MS: "30000",
        POSTGRES_DB: "unit_test",
        POSTGRES_USER: "unit_test",
        POSTGRES_PASSWORD: "unused",
        ...overrides,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

test("repeated signals preserve draining and run resource cleanup once", async ({
  onTestFinished,
}) => {
  const { child, messages, closed } = launchShutdownFixture("3000");
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  const origin: unknown = (await messages.next()).value?.[0];
  assert.equal(typeof origin, "string");
  const response = fetch(`${origin}/api/health/ready`).catch(() => undefined);
  assert.equal((await messages.next()).value?.[0], "probe started");

  assert.ok(child.kill("SIGTERM"));
  assert.equal((await messages.next()).value?.[0], "SIGTERM received");
  assert.ok(child.kill("SIGINT"));
  assert.equal((await messages.next()).value?.[0], "SIGINT received");

  child.send("finish probe");
  const drained = await response;
  assert.equal(drained?.status, 200);
  assert.equal(drained.headers.get("connection"), "close");
  assert.equal((await messages.next()).value?.[0], "cleanup started");
  assert.ok(child.kill("SIGTERM"));
  assert.equal((await messages.next()).value?.[0], "SIGTERM received");
  child.send("finish cleanup");
  assert.equal((await messages.next()).value?.[0], "cleanup finished");
  assert.deepEqual(await closed, [0, null]);
});

test.each(["draining", "cleanup"])(
  "shutdown exits with status 1 when %s exceeds its deadline",
  async (phase) => {
    const { child, messages, closed } = launchShutdownFixture("250");
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    const output = child.stdout?.toArray();
    const origin: unknown = (await messages.next()).value?.[0];
    assert.equal(typeof origin, "string");
    const response = fetch(`${origin}/api/health/ready`).catch(() => undefined);
    assert.equal((await messages.next()).value?.[0], "probe started");

    if (phase === "cleanup") {
      child.send("finish probe");
      assert.equal((await response)?.status, 200);
    }
    assert.ok(child.kill("SIGTERM"));
    assert.equal((await messages.next()).value?.[0], "SIGTERM received");
    if (phase === "cleanup") {
      assert.equal((await messages.next()).value?.[0], "cleanup started");
    }

    assert.deepEqual(await closed, [1, null]);
    if (phase === "draining") assert.equal(await response, undefined);
    assert.match(
      (await output)?.join("") ?? "",
      /"timeoutMs":250,"msg":"API shutdown timed out"/,
    );
  },
);

function launchShutdownFixture(timeout: string) {
  const child = fork(
    fileURLToPath(new URL("./testing/shutdown-fixture.ts", import.meta.url)),
    {
      execArgv: ["--import", "tsx"],
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        LOG_LEVEL: "info",
        SHUTDOWN_TIMEOUT_MS: timeout,
      },
      silent: true,
    },
  );
  return {
    child,
    messages: on(child, "message", { close: ["disconnect"] }),
    closed: once(child, "close"),
  };
}
