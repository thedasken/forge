import assert from "node:assert/strict";
import {
  createTask,
  type deleteTask,
  getDeleteTaskMutationOptions,
  getGetLivenessQueryOptions,
  getGetReadinessQueryOptions,
  getLiveness,
  getTask,
} from "@forge/client";
import { ForgeRequestError } from "@forge/client/errors";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { afterEach, expectTypeOf, test, vi } from "vitest";
import { buildApp } from "../../../apps/api/src/app.js";
import { createTasks } from "../../../apps/api/src/modules/tasks/application/tasks.js";
import { fakeTaskRepository } from "../../../apps/api/src/modules/tasks/testing/fake-task-repository.js";
import { loadConfig } from "../../../apps/api/src/platform/config.js";
import { buildContractFixture } from "../../../apps/api/src/testing/contract-fixture.js";
import { request } from "../src/transport.js";
import {
  echoFixture,
  emptyFixture,
  getEchoFixtureMutationOptions,
  getEmptyFixtureMutationOptions,
} from "./generated/client.js";

afterEach(() => vi.restoreAllMocks());

function useInject(app: ReturnType<typeof buildApp>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    assert.ok(typeof url === "string");
    const request = new Request(new URL(url, "http://forge.test"), init);
    const { method } = request;
    assert.ok(method === "GET" || method === "POST" || method === "DELETE");
    const result = await app.inject({
      method,
      url,
      headers: Object.fromEntries(request.headers),
      ...(request.body && { payload: await request.text() }),
    });
    return new Response(result.statusCode === 204 ? null : result.body, {
      status: result.statusCode,
      headers: { "content-type": String(result.headers["content-type"]) },
    });
  });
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

test("generated health client drives Query success and readiness error states", async ({
  onTestFinished,
}) => {
  const app = buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    checkReadiness: async () => false,
  });
  onTestFinished(() => app.close());
  useInject(app);
  const queryClient = new QueryClient();
  onTestFinished(() => queryClient.clear());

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

test("generated mutation normalizes input and rejects validation and serialization failures", async ({
  onTestFinished,
}) => {
  const app = buildContractFixture();
  onTestFinished(() => app.close());
  useInject(app);
  const queryClient = new QueryClient();
  onTestFinished(() => queryClient.clear());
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

test("generated queries reject transport failures and sanitize unexpected responses", async ({
  onTestFinished,
}) => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const queryClient = new QueryClient();
  onTestFinished(() => queryClient.clear());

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
    fetch.mockImplementation(async () => respond());
    const failed = expectFailure(failure, message);
    await assert.rejects(queryClient.fetchQuery(options), failed);
    const state = queryClient.getQueryState(options.queryKey);
    assert.equal(state?.status, "error");
    failed(state?.error);
  }
});

test("generated empty mutation succeeds with a void result", async ({
  onTestFinished,
}) => {
  const app = buildContractFixture();
  onTestFinished(() => app.close());
  useInject(app);
  const queryClient = new QueryClient();
  onTestFinished(() => queryClient.clear());
  const mutation = new MutationObserver(
    queryClient,
    getEmptyFixtureMutationOptions(),
  );

  expectTypeOf<ReturnType<typeof emptyFixture>>().toEqualTypeOf<
    Promise<void>
  >();
  expectTypeOf<ReturnType<typeof mutation.mutate>>().toEqualTypeOf<
    Promise<void>
  >();
  assert.equal(await emptyFixture(), undefined);
  assert.equal(await mutation.mutate(undefined), undefined);
  assert.equal(mutation.getCurrentResult().status, "success");
  assert.equal(mutation.getCurrentResult().data, undefined);
});

test.each([
  [204, "POST"],
  [205, "POST"],
  [200, "HEAD"],
] as const)(
  "transport skips JSON parsing for HTTP %i with %s",
  async (status, method) => {
    const response = new Response(null, { status });
    const json = vi.spyOn(response, "json");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    assert.equal(await request<void>("/unused", { method }), undefined);
    assert.equal(json.mock.calls.length, 0);
  },
);

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

test.each(["fetch", 200, 500] as const)(
  "generated requests preserve the abort reason at phase %s",
  async (phase) => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      assert.equal(init?.signal, controller.signal);
      if (phase === "fetch") {
        started.resolve();
        return waitForAbort(controller.signal);
      }
      const response = new Response(null, { status: phase });
      vi.spyOn(response, "json").mockImplementation(() => {
        started.resolve();
        return waitForAbort(controller.signal);
      });
      return response;
    });

    const reason = new Error("cancelled by caller");
    const result = assert.rejects(
      getLiveness({ signal: controller.signal }),
      (error) => {
        assert.equal(error, reason);
        return true;
      },
    );
    await started.promise;
    controller.abort(reason);
    await result;
  },
);

test("cancelling generated query options aborts the request and restores cached data", async ({
  onTestFinished,
}) => {
  const queryClient = new QueryClient();
  onTestFinished(() => queryClient.clear());
  const started = Promise.withResolvers<AbortSignal>();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    assert.ok(init?.signal);
    started.resolve(init.signal);
    return waitForAbort(init.signal);
  });

  const options = getGetLivenessQueryOptions();
  queryClient.setQueryData(options.queryKey, { status: "ok" });
  const query = queryClient.fetchQuery(options);
  const signal = await started.promise;
  await queryClient.cancelQueries({ queryKey: options.queryKey });
  assert.deepEqual(await query, { status: "ok" });

  assert.equal(signal.aborted, true);
  const state = queryClient.getQueryState(options.queryKey);
  assert.equal(state?.status, "success");
  assert.equal(state?.fetchStatus, "idle");
  assert.equal(state?.error, null);
  assert.deepEqual(state?.data, { status: "ok" });
});

test("generated Tasks mutation consumes the real 204 response as void", async ({
  onTestFinished,
}) => {
  const app = buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    checkReadiness: async () => true,
    tasks: createTasks(fakeTaskRepository()),
  });
  onTestFinished(() => app.close());
  useInject(app);

  expectTypeOf<ReturnType<typeof deleteTask>>().toEqualTypeOf<Promise<void>>();
  const client = new QueryClient();
  onTestFinished(() => client.clear());
  const mutation = new MutationObserver(client, getDeleteTaskMutationOptions());
  const task = await createTask({
    title: "Delete through the generated client",
  });
  assert.equal(await mutation.mutate({ id: task.id }), undefined);
  assert.equal(mutation.getCurrentResult().status, "success");
  await assert.rejects(
    getTask(task.id),
    expectFailure(
      {
        kind: "http",
        status: 404,
        code: "NOT_FOUND",
      },
      "Route not found",
    ),
  );
});
