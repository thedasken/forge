import swagger from "@fastify/swagger";
import Fastify from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { NoteRepository } from "./notes/repository.js";
import { notesRoutes } from "./notes/routes.js";
import { statusRoutes } from "./status.js";

export function buildApp(repository: NoteRepository) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Forge Fastify spike", version: "0.1.0" },
    },
    transform: jsonSchemaTransform,
  });
  app.register(notesRoutes, { prefix: "/api", repository });
  app.register(statusRoutes, { prefix: "/api" });
  return app;
}
