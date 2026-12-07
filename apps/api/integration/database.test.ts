import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/platform/config.js";
import { loadDatabaseConfig } from "../src/platform/database/config.js";
import { createDatabase } from "../src/platform/database/database.js";
import { migrateDatabase } from "../src/platform/database/migrate.js";
import { startServer } from "../src/server.js";

const project = `forge-test-${randomUUID()}`;
const environment = {
  POSTGRES_DB: "forge_integration",
  POSTGRES_USER: "forge_integration",
  POSTGRES_PASSWORD: randomUUID(),
  POSTGRES_PORT: "0",
  DB_POOL_MAX: "1",
  DB_CONNECTION_TIMEOUT_MS: "1200",
  DB_READINESS_TIMEOUT_MS: "300",
};
const appConfig = loadConfig({ LOG_LEVEL: "silent", PORT: "0" });
const fixture = fileURLToPath(new URL("./migrations", import.meta.url));

function compose(...args: string[]) {
  // These subprocesses get an isolated project, volume, credentials and port.
  return execFileSync(
    "docker",
    [
      "compose",
      "-f",
      fileURLToPath(new URL("../../../compose.yaml", import.meta.url)),
      "-p",
      project,
      ...args,
    ],
    {
      env: { ...process.env, ...environment },
      encoding: "utf8",
      timeout: 65_000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}

let config: ReturnType<typeof loadDatabaseConfig>;

beforeAll(() => {
  compose("up", "-d", "--wait", "--wait-timeout", "45");
  const port = /^127\.0\.0\.1:(\d+)$/.exec(
    compose("port", "postgres", "5432"),
  )?.[1];
  assert.ok(port);
  config = loadDatabaseConfig({ ...environment, POSTGRES_PORT: port });
}, 70_000);

afterAll(() => {
  compose("down", "--volumes", "--timeout", "2");
}, 70_000);

test("fresh startup creates no schema and migrations run safely twice", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const app = await startServer(appConfig, database);
  onTestFinished(() => app.close());
  const ledger = sql`select to_regclass('drizzle.__drizzle_migrations') as relation`;
  assert.deepEqual((await database.db.execute(ledger)).rows, [
    { relation: null },
  ]);
  assert.deepEqual(
    (await database.db.execute(sql`select current_database() as name`)).rows,
    [{ name: environment.POSTGRES_DB }],
  );

  await migrateDatabase(config);
  await migrateDatabase(config);
  const count = sql`select count(*)::int as count from drizzle.__drizzle_migrations`;
  assert.deepEqual((await database.db.execute(count)).rows, [{ count: 0 }]);
  assert.deepEqual(
    (
      await database.db.execute(
        sql`select to_regclass('public.migration_probe') as relation`,
      )
    ).rows,
    [{ relation: null }],
  );

  await migrateDatabase(config, fixture);
  await database.db.execute(sql`insert into migration_probe values (1)`);
  await migrateDatabase(config, fixture);
  assert.deepEqual((await database.db.execute(count)).rows, [{ count: 1 }]);
  assert.deepEqual(
    (await database.db.execute(sql`select id from migration_probe`)).rows,
    [{ id: 1 }],
  );
  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
});

test("readiness expires one shared checkout and returns a late client without querying", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const app = buildApp(appConfig, database);
  onTestFinished(() => app.close());
  const pool = database.db.$client;
  const client = await pool.connect();
  const query = vi.spyOn(client, "query");
  try {
    const started = performance.now();
    const responses = Promise.all(
      Array.from({ length: 20 }, () => app.inject("/api/health/ready")),
    );
    await expect.poll(() => pool.waitingCount).toBe(1);
    assert.ok(
      (await responses).every((response) => response.statusCode === 503),
    );
    assert.ok(performance.now() - started < config.readinessTimeoutMs + 150);
    assert.equal(pool.waitingCount, 1);
    const repeated = await Promise.all(
      Array.from({ length: 20 }, () => app.inject("/api/health/ready")),
    );
    assert.ok(repeated.every((response) => response.statusCode === 503));
    assert.equal(pool.waitingCount, 1);
  } finally {
    client.release();
  }
  try {
    await expect.poll(() => pool.idleCount).toBe(1);
    assert.equal(pool.waitingCount, 0);
    assert.equal(query.mock.calls.length, 0);
  } finally {
    query.mockRestore();
  }
  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
});

test("a paused PostgreSQL times out queries and connections while liveness stays up", {
  timeout: 10_000,
}, async ({ onTestFinished }) => {
  const database = createDatabase(config);
  const app = buildApp(appConfig, database);
  onTestFinished(() => app.close());
  const pool = database.db.$client;

  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
  assert.equal(pool.idleCount, 1);
  compose("pause", "postgres");
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now();
      // The first probe spends part of its budget waiting for an existing client.
      // Later probes have to connect to the paused PostgreSQL from scratch.
      const client = attempt === 0 ? await pool.connect() : undefined;
      const release = delay(220).then(() => client?.release());
      const responses = Promise.all(
        Array.from({ length: 20 }, () => app.inject("/api/health/ready")),
      );
      try {
        assert.equal((await app.inject("/api/health/live")).statusCode, 200);
        assert.ok(
          (await responses).every((response) => response.statusCode === 503),
        );
        assert.ok(
          performance.now() - started < config.readinessTimeoutMs + 150,
        );
      } finally {
        await release;
      }
      await expect.poll(() => pool.totalCount, { timeout: 2500 }).toBe(0);
      assert.equal(pool.waitingCount, 0);
    }
  } finally {
    compose("unpause", "postgres");
  }
  await expect
    .poll(async () => (await app.inject("/api/health/ready")).statusCode)
    .toBe(200);
});

test("shutdown and a failed bind close their real pools", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const app = await startServer(appConfig, database);
  onTestFinished(() => app.close());
  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
  const address = app.server.address();
  assert.ok(address && typeof address === "object");

  const failed = createDatabase(config);
  onTestFinished(() => failed.closeResources());
  assert.equal(await failed.checkReadiness(), true);
  await assert.rejects(
    startServer({ ...appConfig, PORT: address.port }, failed),
    { code: "EADDRINUSE" },
  );

  const client = await database.db.$client.connect();
  let stopped: Promise<void>;
  try {
    assert.equal((await app.inject("/api/health/ready")).statusCode, 503);
    assert.equal(database.db.$client.waitingCount, 1);
    stopped = app.close();
  } finally {
    client.release();
  }
  await stopped;
  for (const { db } of [database, failed]) {
    assert.equal(db.$client.totalCount, 0);
    await assert.rejects(db.$client.connect(), /after calling end/);
  }
});

test("connection errors are logged safely with idle and checked-out states", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const control = createDatabase(config);
  onTestFinished(async () => {
    await Promise.all([database.closeResources(), control.closeResources()]);
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    warn.mockRestore();
  });

  for (const state of ["idle", "checked_out"] as const) {
    const client = await database.db.$client.connect();
    let released = false;
    try {
      const result = await client.query<{ pid: number }>(
        "select pg_backend_pid() as pid",
      );
      const pid = result.rows[0]?.pid;
      assert.ok(pid);
      if (state === "idle") {
        client.release();
        released = true;
      }
      await control.db.execute(sql`select pg_terminate_backend(${pid})`);
      await expect
        .poll(() => warn.mock.calls.at(-1))
        .toEqual([
          JSON.stringify({
            level: "warn",
            event: "postgres_connection_error",
            state,
          }),
        ]);
    } finally {
      if (!released) client.release();
    }
  }
  assert.equal(warn.mock.calls.length, 2);
  assert.equal(await database.checkReadiness(), true);
});

test("migration CLI gives sanitized authentication diagnostics", () => {
  const invalidPassword = randomUUID();
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(
        new URL("../src/platform/database/migrate.ts", import.meta.url),
      ),
    ],
    {
      env: {
        ...process.env,
        ...environment,
        POSTGRES_PORT: String(config.port),
        POSTGRES_PASSWORD: invalidPassword,
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr.trim(),
    JSON.stringify({
      level: "error",
      event: "postgres_migration_failed",
      reason:
        "PostgreSQL authentication failed. Verify the configured role and password.",
    }),
  );
});

test("a stopped PostgreSQL makes readiness unavailable and leaves liveness healthy", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const app = buildApp(appConfig, database);
  onTestFinished(() => app.close());
  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
  compose("stop", "--timeout", "2", "postgres");
  const started = performance.now();
  const response = await app.inject("/api/health/ready");
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { status: "unavailable" });
  assert.ok(performance.now() - started < config.readinessTimeoutMs + 500);
  assert.equal((await app.inject("/api/health/live")).statusCode, 200);
});
