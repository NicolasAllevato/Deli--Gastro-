/** Vinculación del WhatsApp para la ruta interna del bot: binding D1 único (getDb) y el secreto del entorno. Las rutas no tocan el binding. */
import { answerLink, askLink, type AnswerResult, type AskResult } from "./client-link.ts";

/** Secreto con el que se firma el hash del código: el mismo en el alta (portal) y en la validación (bot). */
export function linkSecret(): string {
  return process.env.BETTER_AUTH_SECRET?.trim() ?? "";
}

async function appDb() {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const clientLinkBotApp = {
  ask: async (conversationId: string, code: string, now?: () => Date): Promise<AskResult> =>
    askLink(await appDb(), { conversationId, code }, { secret: linkSecret(), now }),
  answer: async (conversationId: string, answer: "yes" | "no", now?: () => Date): Promise<AnswerResult> =>
    answerLink(await appDb(), { conversationId, answer }, { secret: linkSecret(), now }),
};

export type ClientLinkBotApp = typeof clientLinkBotApp;
