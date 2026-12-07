import { asc, desc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { TaskRepository } from "../application/task-repository.js";
import type { Task } from "../domain/task.js";
import { tasksTable } from "./schema.js";

function toTask(row: typeof tasksTable.$inferSelect): Task {
  return {
    id: row.id,
    title: row.title,
    completed: row.completed,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function drizzleTaskRepository(db: NodePgDatabase): TaskRepository {
  return {
    async insert({ id, title, completed, createdAt, updatedAt }) {
      const [row] = await db
        .insert(tasksTable)
        .values({ id, title, completed, createdAt, updatedAt })
        .returning();
      if (!row) throw new Error("Task insert returned no row");
      return toTask(row);
    },
    async find(id) {
      const [row] = await db
        .select()
        .from(tasksTable)
        .where(eq(tasksTable.id, id));
      return row && toTask(row);
    },
    async list({ limit, offset }) {
      const rows = await db
        .select()
        .from(tasksTable)
        .orderBy(desc(tasksTable.createdAt), asc(tasksTable.id))
        .limit(limit)
        .offset(offset);
      return rows.map(toTask);
    },
    async update(id, changes, updatedAt) {
      const [row] = await db
        .update(tasksTable)
        .set({
          ...changes,
          updatedAt: sql`greatest(${tasksTable.updatedAt}, ${updatedAt.toISOString()}::timestamptz)`,
        })
        .where(eq(tasksTable.id, id))
        .returning();
      return row && toTask(row);
    },
    async delete(id) {
      const rows = await db
        .delete(tasksTable)
        .where(eq(tasksTable.id, id))
        .returning({ id: tasksTable.id });
      return rows.length > 0;
    },
  };
}
