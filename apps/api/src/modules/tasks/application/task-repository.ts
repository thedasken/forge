import type { Task, TaskDetails } from "../domain/task.js";

export interface TaskPage {
  readonly limit: number;
  readonly offset: number;
}

export interface TaskRepository {
  insert(task: Task): Promise<Task>;
  find(id: string): Promise<Task | undefined>;
  list(page: TaskPage): Promise<Task[]>;
  update(
    id: string,
    changes: Partial<TaskDetails>,
    updatedAt: Date,
  ): Promise<Task | undefined>;
  delete(id: string): Promise<boolean>;
}
