import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { statusResponse } from "../contracts/http.js";

export const statusRoutes: FastifyPluginAsync = async (scope) => {
  scope.addHook("onSend", async (_request, reply) => {
    reply.header("x-spike-status", "active");
  });

  scope.withTypeProvider<ZodTypeProvider>().get(
    "/status",
    {
      schema: {
        operationId: "getStatus",
        response: { 200: statusResponse },
      },
    },
    async (_request, reply) => reply.code(200).send({ status: "ok" }),
  );
};
