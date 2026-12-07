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

function migrationFailureReason(error: unknown) {
  // Drizzle can wrap the driver error in a cause. Report only fixed descriptions.
  for (let depth = 0; depth < 4 && error instanceof Error; depth++) {
    if ("code" in error) {
      switch (error.code) {
        case "28P01":
        case "28000":
          return "PostgreSQL authentication failed. Verify the configured role and password.";
        case "3D000":
          return "The configured PostgreSQL database does not exist.";
        case "42501":
          return "The PostgreSQL role lacks migration privileges.";
        case "ECONNREFUSED":
        case "ECONNRESET":
        case "ENOTFOUND":
        case "EAI_AGAIN":
        case "ETIMEDOUT":
        case "57P03":
          return "PostgreSQL could not be reached. Verify the server and connection settings.";
        case "ENOENT":
          return "A migration input file could not be opened.";
      }
    }
    error = error.cause;
  }
  return "Could not apply migrations. Verify PostgreSQL availability and check the migration files and ledger.";
}

if (import.meta.main) {
  try {
    const config = loadDatabaseConfig(process.env);
    try {
      await migrateDatabase(config);
      console.log("Database migrations applied");
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "postgres_migration_failed",
          reason: migrationFailureReason(error),
        }),
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Invalid database configuration",
    );
    process.exitCode = 1;
  }
}
