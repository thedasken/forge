import {
  httpErrorMessages,
  taskListResponse,
  taskResponse,
} from "@forge/contracts";
import { expect, test } from "vitest";
import { buildApp } from "../../../../app.js";
import { loadConfig } from "../../../../platform/config.js";
import { createTasks } from "../../application/tasks.js";
import { fakeTaskRepository } from "../../testing/fake-task-repository.js";

function buildTasksApp() {
  return buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    checkReadiness: async () => true,
    tasks: createTasks(
      fakeTaskRepository(),
      () => new Date("2026-01-01T00:00:00Z"),
    ),
  });
}

test("serves the Tasks CRUD contract", async ({ onTestFinished }) => {
  const app = buildTasksApp();
  onTestFinished(() => app.close());
  const created = await app.inject({
    method: "POST",
    url: "/api/tasks",
    payload: { title: "  Ship it  " },
  });
  expect(created.statusCode).toBe(201);
  const task = taskResponse.parse(created.json());
  expect(task).toMatchObject({
    title: "Ship it",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const url = `/api/tasks/${task.id}`;
  const found = await app.inject(url);
  expect(found.statusCode).toBe(200);
  expect(found.json()).toEqual(task);
  const updated = await app.inject({
    method: "PATCH",
    url,
    payload: { completed: true },
  });
  expect(updated.statusCode).toBe(200);
  expect(updated.json()).toEqual({ ...task, completed: true });

  const list = await app.inject("/api/tasks");
  expect(list.statusCode).toBe(200);
  expect(list.json()).toEqual({
    items: [{ ...task, completed: true }],
    hasMore: false,
  });
  const deleted = await app.inject({ method: "DELETE", url });
  expect(deleted.statusCode).toBe(204);
  expect(deleted.body).toBe("");
  for (const result of [
    await app.inject(url),
    await app.inject({ method: "PATCH", url, payload: { title: "Missing" } }),
    await app.inject({ method: "DELETE", url }),
  ]) {
    expect(result.statusCode).toBe(404);
    expect(result.json()).toEqual({
      code: "NOT_FOUND",
      message: httpErrorMessages.NOT_FOUND,
    });
  }
});

test("validates request bodies, IDs and pagination with the public error contract", async ({
  onTestFinished,
}) => {
  const app = buildTasksApp();
  onTestFinished(() => app.close());
  const url = "/api/tasks/94aebb0a-654a-4b63-859f-0e14f9a75078";
  for (const result of [
    await app.inject({
      method: "POST",
      url: "/api/tasks",
      payload: { title: " " },
    }),
    await app.inject({
      method: "POST",
      url: "/api/tasks",
      payload: { title: "x".repeat(121) },
    }),
    await app.inject({
      method: "POST",
      url: "/api/tasks",
      payload: { title: "Task", id: "extra" },
    }),
    await app.inject({ method: "PATCH", url, payload: {} }),
    await app.inject({ method: "PATCH", url, payload: { completed: "false" } }),
    await app.inject("/api/tasks/invalid"),
    ...(await Promise.all(
      [
        "limit=0",
        "limit=101",
        "limit=2.5",
        "limit=no",
        "limit=1&limit=2",
        "offset=",
        "offset=0x10",
        "offset=-1",
        "offset=1.5",
        "offset=9007199254740992",
        "unexpected=0",
      ].map((query) => app.inject(`/api/tasks?${query}`)),
    )),
  ]) {
    expect(result.statusCode).toBe(400);
    expect(result.json()).toEqual({
      code: "BAD_REQUEST",
      message: httpErrorMessages.BAD_REQUEST,
    });
  }
});

test("returns bounded pages and deterministic UUID ordering for tied timestamps", async ({
  onTestFinished,
}) => {
  const app = buildTasksApp();
  onTestFinished(() => app.close());
  const ids = await Promise.all(
    Array.from({ length: 22 }, async (_, index) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/tasks",
        payload: { title: `Task ${index}` },
      });
      return taskResponse.parse(response.json()).id;
    }),
  );
  ids.sort();
  const first = taskListResponse.parse((await app.inject("/api/tasks")).json());
  const second = taskListResponse.parse(
    (await app.inject("/api/tasks?limit=20&offset=20")).json(),
  );
  const max = taskListResponse.parse(
    (await app.inject("/api/tasks?limit=100")).json(),
  );
  expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 20));
  expect(first.hasMore).toBe(true);
  expect(second.items.map(({ id }) => id)).toEqual(ids.slice(20));
  expect(second.hasMore).toBe(false);
  expect(max.items.map(({ id }) => id)).toEqual(ids);
});
