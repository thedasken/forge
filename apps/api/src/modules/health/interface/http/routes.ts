import {
  healthOkResponse,
  healthUnavailableResponse,
  httpErrorResponse,
} from "@forge/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

export interface HealthDependencies {
  checkReadiness: () => Promise<boolean>;
}

export const healthRoutes: FastifyPluginAsyncZod<HealthDependencies> = async (
  app,
  { checkReadiness },
) => {
  app.get(
    "/health/live",
    {
      schema: {
        operationId: "getLiveness",
        response: { 200: healthOkResponse, 500: httpErrorResponse },
      },
    },
    async (_request, reply) =>
      reply.header("cache-control", "no-store").send({ status: "ok" }),
  );

  app.get(
    "/health/ready",
    {
      schema: {
        operationId: "getReadiness",
        response: {
          200: healthOkResponse,
          503: healthUnavailableResponse,
          500: httpErrorResponse,
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        if (await checkReadiness()) {
          return reply.send({ status: "ok" });
        }
      } catch (error) {
        request.log.warn({ err: error }, "Readiness check failed");
      }

      return reply.code(503).send({ status: "unavailable" });
    },
  );
};
