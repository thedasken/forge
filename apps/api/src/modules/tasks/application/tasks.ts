import {
  InvalidTask,
  type TaskInput,
  taskChanges,
  taskDetails,
} from "../domain/task.js";
import type { TaskPage, TaskRepository } from "./task-repository.js";

export class TaskNotFound extends Error {}

export function createTasks(
  repository: TaskRepository,
  now = () => new Date(),
) {
  return {
    async create(input: { title: string; completed?: boolean | undefined }) {
      const details = taskDetails(input);
      const createdAt = now();
      return repository.insert({
        ...details,
        id: crypto.randomUUID(),
        createdAt,
        updatedAt: createdAt,
      });
    },
    async get(id: string) {
      const task = await repository.find(id);
      if (!task) throw new TaskNotFound();
      return task;
    },
    async list({ limit, offset }: TaskPage = { limit: 20, offset: 0 }) {
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      ) {
        throw new InvalidTask("Invalid task page");
      }
      const items = await repository.list({ limit: limit + 1, offset });
      return { items: items.slice(0, limit), hasMore: items.length > limit };
    },
    async update(id: string, input: TaskInput) {
      const task = await repository.update(id, taskChanges(input), now());
      if (!task) throw new TaskNotFound();
      return task;
    },
    async delete(id: string) {
      if (!(await repository.delete(id))) throw new TaskNotFound();
    },
  };
}

export type Tasks = ReturnType<typeof createTasks>;
