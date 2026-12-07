import assert from "node:assert/strict";
import { test } from "vitest";
import { loadDatabaseConfig } from "./config.js";

const credentials = {
  POSTGRES_DB: "a_database",
  POSTGRES_USER: "a_user",
  POSTGRES_PASSWORD: "a password ",
};

test("database config is typed and preserves password characters", () => {
  assert.deepEqual(loadDatabaseConfig(credentials), {
    host: "127.0.0.1",
    port: 5432,
    database: "a_database",
    user: "a_user",
    password: "a password ",
    max: 10,
    connectionTimeoutMillis: 5000,
    readinessTimeoutMs: 1000,
  });
});

test("database config reports field names without echoing inputs", () => {
  assert.throws(() => loadDatabaseConfig({}), {
    message:
      "Invalid database configuration (POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD)",
  });
  assert.throws(
    () =>
      loadDatabaseConfig({
        ...credentials,
        POSTGRES_HOST: " ",
        POSTGRES_PORT: "65536",
        DB_POOL_MAX: "sensitive_value",
        DB_CONNECTION_TIMEOUT_MS: "0",
        DB_READINESS_TIMEOUT_MS: "0",
      }),
    {
      message:
        "Invalid database configuration (POSTGRES_HOST, POSTGRES_PORT, DB_POOL_MAX, DB_CONNECTION_TIMEOUT_MS, DB_READINESS_TIMEOUT_MS)",
    },
  );
});

test("connection acquisition and readiness timeouts are independently configurable", () => {
  const config = loadDatabaseConfig({
    ...credentials,
    DB_CONNECTION_TIMEOUT_MS: "1800",
    DB_READINESS_TIMEOUT_MS: "250",
  });
  assert.equal(config.connectionTimeoutMillis, 1800);
  assert.equal(config.readinessTimeoutMs, 250);
  for (const DB_CONNECTION_TIMEOUT_MS of [
    "",
    "-1",
    "1.5",
    "1e3",
    "2147483648",
  ]) {
    assert.throws(
      () => loadDatabaseConfig({ ...credentials, DB_CONNECTION_TIMEOUT_MS }),
      {
        message: "Invalid database configuration (DB_CONNECTION_TIMEOUT_MS)",
      },
    );
  }
});
