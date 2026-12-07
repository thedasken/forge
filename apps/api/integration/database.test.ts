import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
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

test("readiness bounds a shared checkout when the pool is exhausted", async ({
  onTestFinished,
}) => {
  const database = createDatabase(config);
  const app = buildApp(appConfig, database);
  onTestFinished(() => app.close());
  const pool = database.db.$client;
  const client = await pool.connect();
  try {
    const started = performance.now();
    const responses = Promise.all(
      Array.from({ length: 20 }, () => app.inject("/api/health/ready")),
    );
    await expect.poll(() => pool.waitingCount).toBe(1);
    assert.ok(
      (await responses).every((response) => response.statusCode === 503),
    );
    assert.ok(performance.now() - started < config.readinessTimeoutMs + 500);
    await expect.poll(() => pool.waitingCount).toBe(0);
  } finally {
    client.release();
  }
  assert.equal((await app.inject("/api/health/ready")).statusCode, 200);
});

test("a paused PostgreSQL times out queries and connections while liveness stays up", async ({
  onTestFinished,
}) => {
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
      await expect.poll(() => pool.totalCount).toBe(0);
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

  await app.close();
  for (const { db } of [database, failed]) {
    assert.equal(db.$client.totalCount, 0);
    await assert.rejects(db.$client.connect(), /after calling end/);
  }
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
