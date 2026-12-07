import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import {
  getGetLivenessQueryOptions,
  getGetReadinessQueryOptions,
  getLiveness,
} from "@forge/client";
import { ForgeRequestError } from "@forge/client/errors";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { buildApp } from "../../../apps/api/src/app.js";
import { loadConfig } from "../../../apps/api/src/platform/config.js";
import { buildContractFixture } from "../../../apps/api/src/testing/contract-fixture.js";
import {
  echoFixture,
  getEchoFixtureMutationOptions,
} from "./generated/client.js";

function useInject(t: TestContext, app: ReturnType<typeof buildApp>) {
  t.after(() => app.close());
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init?: RequestInit) => {
      const request = new Request(new URL(url, "http://forge.test"), init);
      const { method } = request;
      assert.ok(method === "GET" || method === "POST");
      const result = await app.inject({
        method,
        url,
        headers: Object.fromEntries(request.headers),
        ...(request.body && { payload: await request.text() }),
      });
      return new Response(result.body, {
        status: result.statusCode,
        headers: { "content-type": String(result.headers["content-type"]) },
      });
    },
  );
}

function expectFailure(
  expected: ForgeRequestError["failure"],
  message: string,
) {
  return (error: unknown) => {
    assert.ok(error instanceof ForgeRequestError);
    assert.deepEqual(error.failure, expected);
    assert.equal(error.message, message);
    return true;
  };
}

test("generated health client drives Query success and readiness error states", async (t) => {
  const app = buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    checkReadiness: async () => false,
  });
  useInject(t, app);
  const queryClient = new QueryClient();
  t.after(() => queryClient.clear());

  assert.deepEqual(await getLiveness(), { status: "ok" });
  const live = getGetLivenessQueryOptions();
  assert.deepEqual(await queryClient.fetchQuery(live), { status: "ok" });
  assert.equal(queryClient.getQueryState(live.queryKey)?.status, "success");

  const ready = getGetReadinessQueryOptions();
  const unavailable = expectFailure(
    { kind: "http", status: 503, code: undefined },
    "HTTP request failed",
  );
  await assert.rejects(queryClient.fetchQuery(ready), unavailable);
  const state = queryClient.getQueryState(ready.queryKey);
  assert.equal(state?.status, "error");
  unavailable(state?.error);
});

test("generated mutation normalizes input and rejects validation and serialization failures", async (t) => {
  useInject(t, buildContractFixture());
  const queryClient = new QueryClient();
  t.after(() => queryClient.clear());
  const mutation = new MutationObserver(
    queryClient,
    getEchoFixtureMutationOptions(),
  );

  assert.deepEqual(await echoFixture({ text: "  hello  " }), { text: "hello" });
  assert.deepEqual(await mutation.mutate({ data: { text: " world " } }), {
    text: "world",
  });
  assert.equal(mutation.getCurrentResult().status, "success");

  for (const [text, status, code, message] of [
    ["  ", 400, "BAD_REQUEST", "Invalid request"],
    ["invalid-output", 500, "INTERNAL_ERROR", "Internal server error"],
  ] as const) {
    const failed = expectFailure({ kind: "http", status, code }, message);
    await assert.rejects(mutation.mutate({ data: { text } }), failed);
    const result = mutation.getCurrentResult();
    assert.equal(result.status, "error");
    failed(result.error);
  }

  await assert.rejects(
    echoFixture({ text: "hello", ...{ extra: true } }),
    expectFailure(
      { kind: "http", status: 400, code: "BAD_REQUEST" },
      "Invalid request",
    ),
  );
});

test("generated queries reject transport failures and sanitize unexpected responses", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const queryClient = new QueryClient();
  t.after(() => queryClient.clear());

  const live = getGetLivenessQueryOptions();
  const options = { ...live, retry: false };
  for (const [respond, failure, message] of [
    [
      () => Promise.reject(new Error("private socket detail")),
      { kind: "network" },
      "Network request failed",
    ],
    [
      () =>
        new Response("<html>private gateway detail</html>", { status: 502 }),
      { kind: "http", status: 502, code: undefined },
      "HTTP request failed",
    ],
    [
      () =>
        Response.json(
          { code: "UNKNOWN", message: "private detail" },
          { status: 429 },
        ),
      { kind: "http", status: 429, code: undefined },
      "HTTP request failed",
    ],
    [
      () =>
        Response.json(
          { code: "INTERNAL_ERROR", message: "private detail" },
          { status: 500 },
        ),
      { kind: "http", status: 500, code: "INTERNAL_ERROR" },
      "Internal server error",
    ],
    [
      () => new Response(null, { status: 302 }),
      { kind: "http", status: 302, code: undefined },
      "HTTP request failed",
    ],
    [
      () => new Response("private invalid JSON", { status: 200 }),
      { kind: "invalid-response", status: 200 },
      "Invalid server response",
    ],
  ] as const) {
    fetch.mock.mockImplementation(async () => respond());
    const failed = expectFailure(failure, message);
    await assert.rejects(queryClient.fetchQuery(options), failed);
    const state = queryClient.getQueryState(options.queryKey);
    assert.equal(state?.status, "error");
    failed(state?.error);
  }
});
