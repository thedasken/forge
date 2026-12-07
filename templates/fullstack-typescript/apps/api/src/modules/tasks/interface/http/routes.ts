import {
  createTaskRequest,
  httpErrorResponse,
  listTasksQuery,
  taskListResponse,
  taskPath,
  taskResponse,
  updateTaskRequest,
} from "@forge/contracts";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  publicHttpError,
  sendHttpError,
} from "../../../../platform/http/errors.js";
import { TaskNotFound, type Tasks } from "../../application/tasks.js";
import { InvalidTask, type Task } from "../../domain/task.js";

function toResponse(task: Task) {
  return {
    id: task.id,
    title: task.title,
    completed: task.completed,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

const errors = { 400: httpErrorResponse, 500: httpErrorResponse };
const itemErrors = { ...errors, 404: httpErrorResponse };

export const tasksRoutes: FastifyPluginAsync<{ tasks: Tasks }> = async (
  app,
  { tasks },
) => {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.setErrorHandler((error, request, reply) => {
    if (error instanceof InvalidTask)
      return reply.code(400).send(publicHttpError("BAD_REQUEST"));
    if (error instanceof TaskNotFound)
      return reply.code(404).send(publicHttpError("NOT_FOUND"));
    return sendHttpError(error, request, reply);
  });

  routes.post(
    "/tasks",
    {
      schema: {
        operationId: "createTask",
        body: createTaskRequest,
        response: { 201: taskResponse, ...errors },
      },
    },
    async ({ body }, reply) =>
      reply.code(201).send(toResponse(await tasks.create(body))),
  );

  routes.get(
    "/tasks",
    {
      schema: {
        operationId: "listTasks",
        querystring: listTasksQuery,
        response: { 200: taskListResponse, ...errors },
      },
    },
    async ({ query }, reply) => {
      const { items, hasMore } = await tasks.list(query);
      return reply.code(200).send({ items: items.map(toResponse), hasMore });
    },
  );

  routes.get(
    "/tasks/:id",
    {
      schema: {
        operationId: "getTask",
        params: taskPath,
        response: { 200: taskResponse, ...itemErrors },
      },
    },
    async ({ params }, reply) =>
      reply.code(200).send(toResponse(await tasks.get(params.id))),
  );

  routes.patch(
    "/tasks/:id",
    {
      schema: {
        operationId: "updateTask",
        params: taskPath,
        body: updateTaskRequest,
        response: { 200: taskResponse, ...itemErrors },
      },
    },
    async ({ params, body }, reply) =>
      reply.code(200).send(toResponse(await tasks.update(params.id, body))),
  );

  routes.delete(
    "/tasks/:id",
    {
      schema: {
        operationId: "deleteTask",
        params: taskPath,
        response: { 204: z.undefined().describe("No content"), ...itemErrors },
      },
    },
    async ({ params }, reply) => {
      await tasks.delete(params.id);
      return reply.code(204).send();
    },
  );
};
