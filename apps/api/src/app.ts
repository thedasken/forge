import swagger from "@fastify/swagger";
import Fastify from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import {
  type HealthDependencies,
  healthRoutes,
} from "./modules/health/index.js";
import { type Tasks, tasksRoutes } from "./modules/tasks/index.js";
import type { ApiConfig } from "./platform/config.js";
import { publicHttpError, sendHttpError } from "./platform/http/errors.js";

export interface AppDependencies extends HealthDependencies {
  tasks?: Tasks;
  closeResources?: () => Promise<void>;
}

export function buildApp(config: ApiConfig, dependencies: AppDependencies) {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
    frameworkErrors: sendHttpError,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Forge API", version: "0.1.0" },
    },
    transform: jsonSchemaTransform,
  });
  app.setErrorHandler(sendHttpError);
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(publicHttpError("NOT_FOUND")),
  );

  const { checkReadiness, closeResources } = dependencies;
  if (closeResources) {
    app.addHook("onClose", async () => closeResources());
  }
  app.register(healthRoutes, { prefix: "/api", checkReadiness });
  if (dependencies.tasks) {
    app.register(tasksRoutes, { prefix: "/api", tasks: dependencies.tasks });
  }
  return app;
}
