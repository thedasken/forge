import type { FastifyReply, FastifyRequest } from "fastify";

const badRequest = { code: "BAD_REQUEST", message: "Invalid request" };

export function sendHttpError(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const code =
    error instanceof Error && "code" in error ? error.code : undefined;
  switch (code) {
    case "FST_ERR_BAD_URL":
    case "FST_ERR_VALIDATION":
    case "FST_ERR_CTP_EMPTY_JSON_BODY":
    case "FST_ERR_CTP_INVALID_JSON_BODY":
    case "FST_ERR_CTP_INVALID_CONTENT_LENGTH":
      return reply.code(400).send(badRequest);
    case "FST_ERR_CTP_BODY_TOO_LARGE":
      return reply.code(413).send({
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large",
      });
    case "FST_ERR_CTP_INVALID_MEDIA_TYPE":
      return reply.code(415).send({
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported content type",
      });
    case "FST_ERR_MAX_PARAM_LENGTH":
      return reply.code(414).send({
        code: "URI_TOO_LONG",
        message: "Request URI is too long",
      });
    default:
      request.log.error({ err: error }, "Request failed");
      return reply.code(500).send({
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      });
  }
}
