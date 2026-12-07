import { expect, test } from "vitest";
import { InvalidTask } from "../domain/task.js";
import { fakeTaskRepository } from "../testing/fake-task-repository.js";
import { createTasks, TaskNotFound } from "./tasks.js";

test("creates, retrieves, lists, patches and deletes through the repository", async () => {
  const createdAt = new Date("2026-01-01T00:00:00Z");
  const updatedAt = new Date("2026-01-02T00:00:00Z");
  let now = createdAt;
  const tasks = createTasks(fakeTaskRepository(), () => now);
  const task = await tasks.create({ title: "  Ship Forge  " });
  expect(task).toMatchObject({
    title: "Ship Forge",
    completed: false,
    createdAt,
    updatedAt: createdAt,
  });
  expect(await tasks.get(task.id)).toEqual(task);
  expect(await tasks.list({ limit: 1, offset: 0 })).toEqual({
    items: [task],
    hasMore: false,
  });
  now = updatedAt;
  expect(await tasks.update(task.id, { completed: true })).toEqual({
    ...task,
    completed: true,
    updatedAt,
  });
  expect(await tasks.delete(task.id)).toBeUndefined();
  await expect(tasks.get(task.id)).rejects.toThrow(TaskNotFound);
  await expect(tasks.update(task.id, { title: "Missing" })).rejects.toThrow(
    TaskNotFound,
  );
  await expect(tasks.delete(task.id)).rejects.toThrow(TaskNotFound);
});

test("validates writes and bounds pagination for callers outside HTTP", async () => {
  const tasks = createTasks(fakeTaskRepository(), () => new Date(0));
  await expect(tasks.create({ title: " " })).rejects.toThrow(InvalidTask);
  const task = await tasks.create({ title: "Keep me" });
  await expect(tasks.update(task.id, { title: "" })).rejects.toThrow(
    InvalidTask,
  );
  expect(await tasks.get(task.id)).toEqual(task);
  for (const page of [
    { limit: 0, offset: 0 },
    { limit: 101, offset: 0 },
    { limit: 1, offset: -1 },
    { limit: 1, offset: 1.5 },
  ]) {
    await expect(tasks.list(page)).rejects.toThrow(InvalidTask);
  }
  await tasks.create({ title: "Second" });
  expect(await tasks.list({ limit: 1, offset: 0 })).toMatchObject({
    hasMore: true,
  });
  expect(await tasks.list({ limit: 1, offset: 2 })).toEqual({
    items: [],
    hasMore: false,
  });
});
