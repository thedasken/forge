import { type HttpErrorResponse, httpErrorMessages } from "@forge/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";

export function publicHttpError(
  code: HttpErrorResponse["code"],
): HttpErrorResponse {
  return { code, message: httpErrorMessages[code] };
}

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
      return reply.code(400).send(publicHttpError("BAD_REQUEST"));
    case "FST_ERR_CTP_BODY_TOO_LARGE":
      return reply.code(413).send(publicHttpError("PAYLOAD_TOO_LARGE"));
    case "FST_ERR_CTP_INVALID_MEDIA_TYPE":
      return reply.code(415).send(publicHttpError("UNSUPPORTED_MEDIA_TYPE"));
    case "FST_ERR_MAX_PARAM_LENGTH":
      return reply.code(414).send(publicHttpError("URI_TOO_LONG"));
    default:
      request.log.error({ err: error }, "Request failed");
      return reply.code(500).send(publicHttpError("INTERNAL_ERROR"));
  }
}
