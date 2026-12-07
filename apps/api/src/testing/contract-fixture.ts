import { httpErrorResponse } from "@forge/contracts";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { buildApp } from "../app.js";
import { loadConfig } from "../platform/config.js";

export function buildContractFixture() {
  const app = buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    checkReadiness: async () => true,
  });
  app.register(async (scope) => {
    const routes = scope.withTypeProvider<ZodTypeProvider>();
    routes.post(
      "/test/echo",
      {
        schema: {
          operationId: "echoFixture",
          body: z.strictObject({ text: z.string().trim().min(1) }),
          response: {
            200: z.strictObject({ text: z.string().min(1) }),
            400: httpErrorResponse,
            500: httpErrorResponse,
          },
        },
      },
      async ({ body: { text } }, reply) =>
        reply.code(200).send({ text: text === "invalid-output" ? "" : text }),
    );
    routes.post(
      "/test/empty",
      {
        schema: {
          operationId: "emptyFixture",
          response: { 204: z.undefined().describe("No content") },
        },
      },
      async (_request, reply) => reply.code(204).send(),
    );
  });
  return app;
}
