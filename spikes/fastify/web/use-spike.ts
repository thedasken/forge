import { createNoteBody } from "../contracts/http.js";
import { useCreateNote, useGetStatus } from "../generated/client.js";

export function useSpike() {
  const status = useGetStatus();
  const createNote = useCreateNote();

  return {
    status,
    createNote,
    submitNote(text: string) {
      return createNote.mutateAsync({ data: createNoteBody.parse({ text }) });
    },
  };
}
