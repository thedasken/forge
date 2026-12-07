import assert from "node:assert/strict";
import { test } from "vitest";
import { loadConfig } from "./config.js";

test("validates and normalizes environment settings", () => {
  assert.deepEqual(loadConfig({}), {
    HOST: "127.0.0.1",
    PORT: 3000,
    LOG_LEVEL: "info",
    SHUTDOWN_TIMEOUT_MS: 30000,
  });
  assert.deepEqual(
    loadConfig({
      HOST: " 0.0.0.0 ",
      PORT: "8080",
      LOG_LEVEL: "debug",
      SHUTDOWN_TIMEOUT_MS: "1000",
    }),
    {
      HOST: "0.0.0.0",
      PORT: 8080,
      LOG_LEVEL: "debug",
      SHUTDOWN_TIMEOUT_MS: 1000,
    },
  );
  for (const PORT of ["", "-1", "3e3", "65536", "123.4", "secret"]) {
    assert.throws(() => loadConfig({ PORT }), {
      message: "Invalid API configuration (PORT)",
    });
  }
  for (const SHUTDOWN_TIMEOUT_MS of [
    "",
    "0",
    "-1",
    "1.5",
    "1e3",
    "2147483648",
  ]) {
    assert.throws(() => loadConfig({ SHUTDOWN_TIMEOUT_MS }), {
      message: "Invalid API configuration (SHUTDOWN_TIMEOUT_MS)",
    });
  }
  assert.throws(() => loadConfig({ HOST: " ", LOG_LEVEL: "verbose" }), {
    message: "Invalid API configuration (HOST, LOG_LEVEL)",
  });
});
