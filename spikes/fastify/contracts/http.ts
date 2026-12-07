import { z } from "zod";

export const createNoteBody = z.strictObject({
  text: z.string().trim().min(1).max(120),
});

export const noteResponse = z.object({
  text: z.string().min(1).max(120),
});

export const statusResponse = z.object({
  status: z.literal("ok"),
});

export const requestError = z.object({
  message: z.string(),
});
