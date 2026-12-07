import Fastify from "fastify";
import {
  type HealthDependencies,
  healthRoutes,
} from "./modules/health/index.js";
import type { ApiConfig } from "./platform/config.js";
import { sendHttpError } from "./platform/http/errors.js";

export interface AppDependencies extends HealthDependencies {
  closeResources?: () => Promise<void>;
}

export function buildApp(config: ApiConfig, dependencies: AppDependencies) {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
    frameworkErrors: sendHttpError,
  });
  app.setErrorHandler(sendHttpError);
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ code: "NOT_FOUND", message: "Route not found" }),
  );

  const { checkReadiness, closeResources } = dependencies;
  if (closeResources) {
    app.addHook("onClose", async () => closeResources());
  }
  app.register(healthRoutes, { prefix: "/api", checkReadiness });
  return app;
}
