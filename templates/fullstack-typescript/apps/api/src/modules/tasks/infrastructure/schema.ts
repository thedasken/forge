import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const tasksTable = pgTable(
  "tasks",
  {
    id: uuid().primaryKey(),
    title: varchar({ length: 120 }).notNull(),
    completed: boolean().notNull().default(false),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
  },
  (table) => [
    check("tasks_title_non_blank", sql`${table.title} ~ '[^[:space:]]'`),
    check(
      "tasks_updated_at_gte_created_at",
      sql`${table.updatedAt} >= ${table.createdAt}`,
    ),
    index("tasks_created_at_id_idx").on(table.createdAt.desc(), table.id.asc()),
  ],
);
