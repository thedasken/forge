import { z } from "zod";

export const healthOkResponse = z.strictObject({ status: z.literal("ok") });
export const healthUnavailableResponse = z.strictObject({
  status: z.literal("unavailable"),
});

export type HealthOkResponse = z.infer<typeof healthOkResponse>;
export type HealthUnavailableResponse = z.infer<
  typeof healthUnavailableResponse
>;

export const httpErrorCode = z.enum([
  "BAD_REQUEST",
  "NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "URI_TOO_LONG",
  "UNSUPPORTED_MEDIA_TYPE",
  "INTERNAL_ERROR",
]);

export const httpErrorResponse = z.strictObject({
  code: httpErrorCode,
  message: z.string(),
});

export type HttpErrorResponse = z.infer<typeof httpErrorResponse>;

export const httpErrorMessages = {
  BAD_REQUEST: "Invalid request",
  NOT_FOUND: "Route not found",
  PAYLOAD_TOO_LARGE: "Request body is too large",
  URI_TOO_LONG: "Request URI is too long",
  UNSUPPORTED_MEDIA_TYPE: "Unsupported content type",
  INTERNAL_ERROR: "Internal server error",
} satisfies Record<HttpErrorResponse["code"], string>;

export {
  createTaskRequest,
  listTasksQuery,
  taskListResponse,
  taskPath,
  taskResponse,
  updateTaskRequest,
} from "./tasks.js";
