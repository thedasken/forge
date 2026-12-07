import type { FastifyPluginAsync } from "fastify";

export interface HealthDependencies {
  checkReadiness: () => Promise<boolean>;
}

export const healthRoutes: FastifyPluginAsync<HealthDependencies> = async (
  app,
  { checkReadiness },
) => {
  app.get("/health/live", async (_request, reply) =>
    reply.header("cache-control", "no-store").send({ status: "ok" }),
  );

  app.get("/health/ready", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (await checkReadiness()) {
        return reply.send({ status: "ok" });
      }
    } catch (error) {
      request.log.warn({ err: error }, "Readiness check failed");
    }

    return reply.code(503).send({ status: "unavailable" });
  });
};
