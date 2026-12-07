import { type AppDependencies, buildApp } from "./app.js";
import { createTasks } from "./modules/tasks/index.js";
import { drizzleTaskRepository } from "./modules/tasks/infrastructure/drizzle-task-repository.js";
import { type ApiConfig, loadConfig } from "./platform/config.js";
import { loadDatabaseConfig } from "./platform/database/config.js";
import { createDatabase } from "./platform/database/database.js";

export async function startServer(
  config: ApiConfig,
  dependencies: AppDependencies,
) {
  const app = buildApp(config, dependencies);
  let closing: Promise<void> | undefined;

  function shutdown() {
    if (closing) return closing;

    const timeout = setTimeout(() => {
      app.log.error(
        { timeoutMs: config.SHUTDOWN_TIMEOUT_MS },
        "API shutdown timed out",
      );
      process.exit(1);
    }, config.SHUTDOWN_TIMEOUT_MS);

    closing = app.close().finally(() => {
      clearTimeout(timeout);
      removeSignalHandlers();
    });
    return closing;
  }

  function onSignal() {
    if (closing) return;

    void shutdown().catch((error: unknown) => {
      app.log.error({ err: error }, "API shutdown failed");
      process.exit(1);
    });
  }

  function removeSignalHandlers() {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  app.addHook("onSend", async (_request, reply, payload) => {
    // At shutdown, connections that are still busy can outlive Node's idle sweep.
    if (closing) reply.header("connection", "close");
    return payload;
  });
  app.addHook("onClose", async () => {
    if (!closing) removeSignalHandlers();
  });

  try {
    await app.listen({ host: config.HOST, port: config.PORT });
    return app;
  } catch (error) {
    await shutdown().catch((cleanupError: unknown) => {
      app.log.error(
        { err: cleanupError },
        "API cleanup after startup failure failed",
      );
    });
    throw error;
  }
}

if (import.meta.main) {
  try {
    const config = loadConfig(process.env);
    const database = createDatabase(loadDatabaseConfig(process.env));
    await startServer(config, {
      ...database,
      tasks: createTasks(drizzleTaskRepository(database.db)),
    });
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "API startup failed",
    );
    process.exitCode = 1;
  }
}
