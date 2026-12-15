/** Vinculación del WhatsApp para la ruta interna del bot: binding D1 único (getDb) y el secreto del entorno. Las rutas no tocan el binding. */
import { answerLink, askLink, unlinkByConversation, type AnswerResult, type AskResult, type UnlinkByConversationResult } from "./client-link.ts";

const MIN_SECRET_LENGTH = 32;

/** Falta el secreto con el que se firma el código: la vinculación no puede funcionar (las rutas responden 503). */
export class LinkSecretError extends Error {
  constructor() {
    super("BETTER_AUTH_SECRET falta o es demasiado corto para firmar los códigos de vinculación.");
    this.name = "LinkSecretError";
  }
}

/** Secreto con el que se firma el hash del código: el mismo en el alta (portal) y en la validación (bot). Falla cerrado: sin él no hay vinculación. */
export function linkSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (secret.length < MIN_SECRET_LENGTH) throw new LinkSecretError();
  return secret;
}

/** Perfil del portal, donde el cliente termina la vinculación; sin PEDIDOS_URL el bot no pone enlace. */
export function linkPortalUrl(): string | undefined {
  const base = process.env.PEDIDOS_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/cliente/perfil` : undefined;
}

async function appDb() {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const clientLinkBotApp = {
  ask: async (conversationId: string, code: string, now?: () => Date): Promise<AskResult> =>
    askLink(await appDb(), { conversationId, code }, { secret: linkSecret(), now, portalUrl: linkPortalUrl() }),
  answer: async (conversationId: string, answer: "yes" | "no", now?: () => Date): Promise<AnswerResult> =>
    answerLink(await appDb(), { conversationId, answer }, { now, portalUrl: linkPortalUrl() }),
  unlink: async (conversationId: string, now?: () => Date): Promise<UnlinkByConversationResult> =>
    unlinkByConversation(await appDb(), conversationId, { now }),
};

export type ClientLinkBotApp = typeof clientLinkBotApp;
