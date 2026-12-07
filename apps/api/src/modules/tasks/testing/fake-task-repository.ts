import type { TaskRepository } from "../application/task-repository.js";
import type { Task } from "../domain/task.js";

export function fakeTaskRepository(): TaskRepository {
  const tasks = new Map<string, Task>();
  return {
    async insert(task) {
      tasks.set(task.id, task);
      return task;
    },
    async find(id) {
      return tasks.get(id);
    },
    async list({ limit, offset }) {
      return [...tasks.values()]
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            a.id.localeCompare(b.id),
        )
        .slice(offset, offset + limit);
    },
    async update(id, changes, updatedAt) {
      const current = tasks.get(id);
      if (!current) return undefined;
      const task = { ...current, ...changes, updatedAt };
      tasks.set(id, task);
      return task;
    },
    async delete(id) {
      return tasks.delete(id);
    },
  };
}
