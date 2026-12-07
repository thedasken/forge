import assert from "node:assert/strict";
import {
  healthOkResponse,
  healthUnavailableResponse,
  httpErrorResponse,
} from "@forge/contracts";
import type { OpenAPIV3_1 } from "openapi-types";
import { test, vi } from "vitest";
import { z } from "zod";
import { buildApp } from "./app.js";
import { loadConfig } from "./platform/config.js";

const config = loadConfig({ LOG_LEVEL: "silent" });

test("liveness stays independent of readiness and readiness hides probe errors", async ({
  onTestFinished,
}) => {
  const checkReadiness = vi.fn(async () => true);
  const app = buildApp(config, { checkReadiness });
  onTestFinished(() => app.close());

  const live = await app.inject("/api/health/live");
  assert.equal(live.statusCode, 200);
  assert.deepEqual(live.json(), { status: "ok" });
  assert.equal(live.headers["cache-control"], "no-store");
  assert.equal(checkReadiness.mock.calls.length, 0);
  assert.ok(!app.server.listening);

  const ready = await app.inject("/api/health/ready");
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.json(), { status: "ok" });
  assert.equal(ready.headers["cache-control"], "no-store");

  checkReadiness
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("private dependency failure"));
  for (let attempt = 0; attempt < 2; attempt++) {
    const unavailable = await app.inject("/api/health/ready");
    assert.equal(unavailable.statusCode, 503);
    assert.deepEqual(unavailable.json(), { status: "unavailable" });
  }
  assert.equal((await app.inject("/api/health/live")).statusCode, 200);
  assert.equal(checkReadiness.mock.calls.length, 3);
});

test("maps framework and handler errors to stable public responses", async ({
  onTestFinished,
}) => {
  const app = buildApp(config, { checkReadiness: async () => true });
  onTestFinished(() => app.close());
  app.register(async (scope) => {
    scope.post(
      "/example/:id",
      {
        bodyLimit: 64,
        schema: {
          body: z.object({ value: z.string() }),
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
    assert.deepEqual(httpErrorResponse.parse(response.json()), {
      code,
      message,
    });
  }
});

test("documents the statuses and JSON schemas served by production health routes", async ({
  onTestFinished,
}) => {
  const checkReadiness = vi.fn(async () => true).mockResolvedValueOnce(false);
  const app = buildApp(config, { checkReadiness });
  onTestFinished(() => app.close());
  await app.ready();

  const document = app.swagger();
  assert.ok("openapi" in document);
  assert.equal(document.openapi, "3.1.0");
  const { paths } = document as OpenAPIV3_1.Document;
  assert.deepEqual(Object.keys(paths ?? {}).sort(), [
    "/api/health/live",
    "/api/health/ready",
  ]);

  for (const [path, status, schema] of [
    ["/api/health/live", 200, healthOkResponse],
    ["/api/health/ready", 503, healthUnavailableResponse],
    ["/api/health/ready", 200, healthOkResponse],
  ] as const) {
    const response = await app.inject(path);
    assert.equal(response.statusCode, status);
    const responses: OpenAPIV3_1.ResponsesObject | undefined =
      paths?.[path]?.get?.responses;
    assert.deepEqual(
      Object.keys(responses ?? {}),
      path.endsWith("/live") ? ["200", "500"] : ["200", "500", "503"],
    );
    const documented = responses?.[status];
    assert.ok(documented && "content" in documented);
    const wireSchema = documented.content?.["application/json"]?.schema;
    assert.ok(wireSchema && !("$ref" in wireSchema));
    assert.deepEqual(wireSchema.required, ["status"]);
    assert.equal(wireSchema.additionalProperties, false);
    assert.deepEqual(wireSchema.properties?.status, {
      type: "string",
      enum: [schema.parse(response.json()).status],
    });
    const internalError = responses?.[500];
    assert.ok(internalError && "content" in internalError);
    const { $schema: _dialect, ...errorSchema } =
      z.toJSONSchema(httpErrorResponse);
    assert.deepEqual(
      internalError.content?.["application/json"]?.schema,
      errorSchema,
    );
  }
});
