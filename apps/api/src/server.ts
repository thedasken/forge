import { type AppDependencies, buildApp } from "./app.js";
import { type ApiConfig, loadConfig } from "./platform/config.js";

export async function startServer(
  config: ApiConfig,
  dependencies: AppDependencies,
) {
  const app = buildApp(config, dependencies);
  let closing: Promise<void> | undefined;

  function shutdown() {
    closing ??= app
      .close()
      .catch((error: unknown) => {
        app.log.error({ err: error }, "API shutdown failed");
        process.exitCode = 1;
      })
      .finally(() => {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
      });
    return closing;
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  app.addHook("onClose", async () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  });

  try {
    await app.listen({ host: config.HOST, port: config.PORT });
    return app;
  } catch (error) {
    await shutdown();
    throw error;
  }
}

if (import.meta.main) {
  try {
    await startServer(loadConfig(process.env), {
      checkReadiness: async () => true,
    });
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "API startup failed",
    );
    process.exitCode = 1;
  }
}
