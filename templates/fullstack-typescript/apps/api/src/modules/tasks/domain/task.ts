export interface TaskDetails {
  readonly title: string;
  readonly completed: boolean;
}

export interface TaskInput {
  title?: string | undefined;
  completed?: boolean | undefined;
}

export interface Task extends TaskDetails {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export class InvalidTask extends Error {}

function normalizeTitle(value: string) {
  const title = value.trim();
  if (title.length < 1 || title.length > 120 || title.includes("\u0000")) {
    throw new InvalidTask(
      "Task title must contain 1–120 characters and no null bytes",
    );
  }
  return title;
}

export function taskDetails(input: {
  title: string;
  completed?: boolean | undefined;
}): TaskDetails {
  return {
    title: normalizeTitle(input.title),
    completed: input.completed ?? false,
  };
}

export function taskChanges(input: TaskInput): Partial<TaskDetails> {
  const { title, completed } = input;
  if (title === undefined && completed === undefined) {
    throw new InvalidTask("Provide at least one task field to update");
  }
  return {
    ...(title === undefined ? {} : { title: normalizeTitle(title) }),
    ...(completed === undefined ? {} : { completed }),
  };
}
