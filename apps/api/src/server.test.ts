import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./platform/config.js";
import { startServer } from "./server.js";

const config = loadConfig({ PORT: "0", LOG_LEVEL: "silent" });

test("the entry point rejects invalid configuration and exits with status 1", async () => {
  const child = launch("invalid");
  const errors = child.stderr.toArray();
  assert.deepEqual(await once(child, "close"), [1, null]);
  assert.equal(
    (await errors).join("").trim(),
    "Invalid API configuration (PORT)",
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`the entry point listens, logs JSON and shuts down on ${signal}`, {
    timeout: 5000,
  }, async (t) => {
    const child = launch("0");
    t.after(() => child.kill("SIGKILL"));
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
    const response = await fetch(`${address}/api/health/ready`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    assert.ok(child.kill(signal));
    assert.deepEqual(await exit, [0, null]);
  });
}

test("shutdown drains an in-flight request before releasing resources", {
  timeout: 5000,
}, async (t) => {
  const probeStarted = Promise.withResolvers<void>();
  const probe = Promise.withResolvers<boolean>();
  const closeResources = t.mock.fn(async () => {});
  const app = await startServer(config, {
    async checkReadiness() {
      probeStarted.resolve();
      return probe.promise;
    },
    closeResources,
  });
  t.after(async () => {
    probe.resolve(true);
    await app.close();
  });
  const response = fetch(`${app.listeningOrigin}/api/health/ready`);
  await probeStarted.promise;
  const closed = app.close();
  assert.equal(closeResources.mock.callCount(), 0);
  probe.resolve(true);
  assert.equal((await response).status, 200);
  await closed;
  await app.close();
  assert.equal(closeResources.mock.callCount(), 1);
});

test("a listen failure releases resources and removes signal handlers", async (t) => {
  const existing = await startServer(config, {
    checkReadiness: async () => true,
  });
  t.after(() => existing.close());
  const address = existing.server.address();
  assert.ok(address && typeof address === "object");
  const signalHandlers = process.listeners("SIGTERM");
  const closeResources = t.mock.fn(async () => {});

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

  assert.equal(closeResources.mock.callCount(), 1);
  assert.deepEqual(process.listeners("SIGTERM"), signalHandlers);
});

function launch(port: string) {
  return spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./server.ts", import.meta.url))],
    {
      env: { ...process.env, HOST: "127.0.0.1", PORT: port, LOG_LEVEL: "info" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
