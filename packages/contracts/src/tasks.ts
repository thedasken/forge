import { z } from "zod";

const title = z
  .string()
  .trim()
  .min(1, "Enter a title")
  .max(120, "Use 120 characters or fewer")
  .regex(/^[^\0]*$/, "Title cannot contain null bytes");

export const createTaskRequest = z.strictObject({
  title,
  completed: z.boolean().optional(),
});

export const updateTaskRequest = createTaskRequest
  .partial()
  .refine(
    ({ title, completed }) => title !== undefined || completed !== undefined,
    "Provide at least one task field to update",
  );

export const taskPath = z.strictObject({ id: z.uuid() });

function readPageNumber(value: unknown) {
  return typeof value === "string" && /^\d+$/.test(value)
    ? Number(value)
    : value;
}

export const listTasksQuery = z.strictObject({
  limit: z
    .preprocess(readPageNumber, z.number().int().min(1).max(100))
    .default(20),
  offset: z
    .preprocess(readPageNumber, z.number().int().nonnegative())
    .default(0),
});

export const taskResponse = z.strictObject({
  id: z.uuid(),
  title: z.string().min(1).max(120),
  completed: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const taskListResponse = z.strictObject({
  items: z.array(taskResponse),
  hasMore: z.boolean(),
});
