import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { loadConfig } from "./platform/config.js";

const config = loadConfig({ LOG_LEVEL: "silent" });

test("validates and normalizes environment settings", () => {
  assert.deepEqual(loadConfig({}), {
    HOST: "127.0.0.1",
    PORT: 3000,
    LOG_LEVEL: "info",
  });
  assert.deepEqual(
    loadConfig({ HOST: " 0.0.0.0 ", PORT: "8080", LOG_LEVEL: "debug" }),
    { HOST: "0.0.0.0", PORT: 8080, LOG_LEVEL: "debug" },
  );
  for (const PORT of ["", "-1", "3e3", "65536", "123.4", "secret"]) {
    assert.throws(() => loadConfig({ PORT }), {
      message: "Invalid API configuration (PORT)",
    });
  }
  assert.throws(() => loadConfig({ HOST: " ", LOG_LEVEL: "verbose" }), {
    message: "Invalid API configuration (HOST, LOG_LEVEL)",
  });
});

test("liveness stays independent of readiness and readiness hides probe errors", async (t) => {
  const checkReadiness = t.mock.fn(async () => true);
  const app = buildApp(config, { checkReadiness });
  t.after(() => app.close());

  const live = await app.inject("/api/health/live");
  assert.equal(live.statusCode, 200);
  assert.deepEqual(live.json(), { status: "ok" });
  assert.equal(live.headers["cache-control"], "no-store");
  assert.equal(checkReadiness.mock.callCount(), 0);
  assert.ok(!app.server.listening);

  const ready = await app.inject("/api/health/ready");
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.json(), { status: "ok" });
  assert.equal(ready.headers["cache-control"], "no-store");

  checkReadiness.mock.mockImplementationOnce(async () => false, 1);
  checkReadiness.mock.mockImplementationOnce(async () => {
    throw new Error("private dependency failure");
  }, 2);
  for (let attempt = 0; attempt < 2; attempt++) {
    const unavailable = await app.inject("/api/health/ready");
    assert.equal(unavailable.statusCode, 503);
    assert.deepEqual(unavailable.json(), { status: "unavailable" });
  }
  assert.equal((await app.inject("/api/health/live")).statusCode, 200);
  assert.equal(checkReadiness.mock.callCount(), 3);
});

test("maps framework and handler errors to stable public responses", async (t) => {
  const app = buildApp(config, { checkReadiness: async () => true });
  t.after(() => app.close());
  app.register(async (scope) => {
    scope.post(
      "/example/:id",
      {
        bodyLimit: 64,
        schema: {
          body: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "string" } },
          },
        },
      },
      async () => {
        throw Object.assign(new Error("private handler failure"), {
          statusCode: 418,
        });
      },
    );
  });
  for (const [url, type, payload, status, code, message] of [
    [
      "/example/id",
      "application/json",
      "{",
      400,
      "BAD_REQUEST",
      "Invalid request",
    ],
    [
      "/example/id",
      "application/json",
      "{}",
      400,
      "BAD_REQUEST",
      "Invalid request",
    ],
    [
      "/example/%zz",
      "application/json",
      "{}",
      400,
      "BAD_REQUEST",
      "Invalid request",
    ],
    [
      "/example/id",
      "application/json",
      "a".repeat(65),
      413,
      "PAYLOAD_TOO_LARGE",
      "Request body is too large",
    ],
    [
      "/example/id",
      "application/xml",
      "<a/>",
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Unsupported content type",
    ],
    ["/missing", "application/json", "{}", 404, "NOT_FOUND", "Route not found"],
    [
      "/example/id",
      "application/json",
      '{"value":"ok"}',
      500,
      "INTERNAL_ERROR",
      "Internal server error",
    ],
  ] as const) {
    const response = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": type },
      payload,
    });
    assert.equal(response.statusCode, status, response.body);
    assert.deepEqual(response.json(), { code, message });
  }
});
