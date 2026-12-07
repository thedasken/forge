import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  createNoteBody,
  noteResponse,
  requestError,
} from "../../contracts/http.js";
import type { NoteRepository } from "./repository.js";

export const notesRoutes: FastifyPluginAsync<{
  repository: NoteRepository;
}> = async (scope, { repository }) => {
  scope.addHook("onSend", async (_request, reply) => {
    reply.header("x-spike-notes", "active");
  });

  scope.withTypeProvider<ZodTypeProvider>().post(
    "/notes",
    {
      schema: {
        operationId: "createNote",
        body: createNoteBody,
        response: { 201: noteResponse, 400: requestError },
      },
    },
    async (request, reply) => {
      const note = await repository.save({ text: request.body.text });
      return reply.code(201).send(note);
    },
  );
};
