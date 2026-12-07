import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { type DatabaseConfig, loadDatabaseConfig } from "./config.js";
import { createDatabase } from "./database.js";

export async function migrateDatabase(
  config: DatabaseConfig,
  migrationsFolder = fileURLToPath(
    new URL("../../../drizzle", import.meta.url),
  ),
) {
  const database = createDatabase(config);
  try {
    await migrate(database.db, { migrationsFolder });
  } finally {
    await database.closeResources();
  }
}

if (import.meta.main) {
  try {
    const config = loadDatabaseConfig(process.env);
    try {
      await migrateDatabase(config);
      console.log("Database migrations applied");
    } catch {
      console.error("Database migration failed");
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Invalid database configuration",
    );
    process.exitCode = 1;
  }
}
