import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import {
  noteResponse,
  requestError,
  statusResponse,
} from "../contracts/http.js";
import { createNote, getGetStatusQueryOptions } from "../generated/client.js";
import { buildApp } from "./app.js";
import type { Note } from "./notes/repository.js";

test("rejects invalid input before the port and serializes the saved note", async (t) => {
  const saved: Note[] = [];
  const app = buildApp({
    async save(note) {
      saved.push(note);
      return { text: `${note.text} saved`, internal: "repository only" };
    },
  });
  t.after(() => app.close());

  for (const payload of [
    { text: "  " },
    { text: 42 },
    { text: "ok", extra: true },
  ]) {
    const response = await app.inject({
      method: "POST",
      url: "/api/notes",
      payload,
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(Object.keys(response.json()), ["message"]);
    requestError.parse(response.json());
  }
  assert.deepEqual(saved, []);

  const result = await app.inject({
    method: "POST",
    url: "/api/notes",
    payload: { text: "  hello  " },
  });
  assert.equal(result.statusCode, 201);
  assert.deepEqual(result.json(), { text: "hello saved" });
  noteResponse.parse(result.json());
  assert.deepEqual(saved, [{ text: "hello" }]);
  assert.equal(result.headers["x-spike-notes"], "active");
  assert.equal(result.headers["x-spike-status"], undefined);

  const status = await app.inject("/api/status");
  assert.equal(status.statusCode, 200);
  assert.deepEqual(statusResponse.parse(status.json()), { status: "ok" });
  assert.equal(status.headers["x-spike-status"], "active");
  assert.equal(status.headers["x-spike-notes"], undefined);
  assert.deepEqual(saved, [{ text: "hello" }]);
});

test("rejects an invalid repository response during serialization", async (t) => {
  const app = buildApp({
    async save() {
      return { text: "" };
    },
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: "POST",
    url: "/api/notes",
    payload: { text: "valid request" },
  });
  assert.equal(response.statusCode, 500);
});

test("generated fetch client and query options work against Inject", async (t) => {
  const app = buildApp({
    async save(note) {
      return note;
    },
  });
  const queryClient = new QueryClient();
  t.after(() => {
    queryClient.clear();
    return app.close();
  });

  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init?: RequestInit) => {
      const request = new Request(new URL(url, "http://spike.test"), init);
      const { method } = request;
      assert.ok(method === "GET" || method === "POST");
      const response = await app.inject({
        method,
        url,
        headers: Object.fromEntries(request.headers),
        ...(request.body && { payload: await request.text() }),
      });
      return new Response(response.body, { status: response.statusCode });
    },
  );

  const options = getGetStatusQueryOptions();
  const status = await queryClient.fetchQuery(options);
  assert.equal(status.status, 200);
  assert.deepEqual(status.data, { status: "ok" });
  assert.deepEqual(queryClient.getQueryData(options.queryKey), status);

  const created = await createNote({ text: "from client" });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data, { text: "from client" });
  assert.equal((await createNote({ text: " " })).status, 400);
});
