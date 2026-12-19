import { z } from "zod";

const MAX_CHARS = 4000;
const MAX_TURNS = 12;

/** Charla que manda el panel. Si es larga se recorta en vez de rechazarse: solo importan los últimos mensajes. */
export const analystChatSchema = z.object({
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).transform((t) => t.slice(0, MAX_CHARS)) }))
    .min(1)
    .max(500)
    .transform((turns) => turns.slice(-MAX_TURNS)),
});
