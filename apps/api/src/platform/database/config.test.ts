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
        DB_READINESS_TIMEOUT_MS: "0",
      }),
    {
      message:
        "Invalid database configuration (POSTGRES_HOST, POSTGRES_PORT, DB_POOL_MAX, DB_READINESS_TIMEOUT_MS)",
    },
  );
});
