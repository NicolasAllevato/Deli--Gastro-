/** Vinculación del WhatsApp para la ruta interna del bot: binding D1 único (getDb) y el secreto del entorno. Las rutas no tocan el binding. */
import { expireStaleLinks, sweepIncomplete, SWEEP_DAY_KEY_PREFIX, type SweepResult } from "./client-link-sweep.ts";
import { runOncePerDay, type OncePerDay } from "../daily-claim.ts";
import type { createAdminClient } from "@/utils/db/admin";
import type { SqlDatabase } from "./sql.ts";
import { answerLink, askLink, expireStaleLink, isMissingLinkSchema, pendingSignupLast4, unlinkByConversation, type AnswerResult, type AskResult, type UnlinkByConversationResult } from "./client-link.ts";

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

/** Para el mail de confirmación del alta (y de todo reenvío): a qué WhatsApp se unirá la cuenta. Tira si no se puede saber. */
export async function pendingSignupLast4App(email: string, open: () => Promise<SqlDatabase> = appDb): Promise<string | null> {
  try {
    return await pendingSignupLast4(await open(), email);
  } catch (error: unknown) {
    // Sin la migración no existe ninguna unión pendiente.
    if (isMissingLinkSchema(error)) return null;
    throw error;
  }
}

export const clientLinkBotApp = {
  ask: async (conversationId: string, code: string, now?: () => Date): Promise<AskResult> =>
    askLink(await appDb(), { conversationId, code }, { secret: linkSecret(), now, portalUrl: linkPortalUrl() }),
  answer: async (conversationId: string, answer: "yes" | "no", now?: () => Date): Promise<AnswerResult> =>
    answerLink(await appDb(), { conversationId, answer }, { now, portalUrl: linkPortalUrl() }),
  unlink: async (conversationId: string, now?: () => Date): Promise<UnlinkByConversationResult> =>
    unlinkByConversation(await appDb(), conversationId, { now }),
  expire: async (clientId: string, verifiedAt: string, now?: () => Date): Promise<{ ok: boolean }> =>
    expireStaleLink(await appDb(), clientId, verifiedAt, { now }),
};

/** Barrido diario de vinculaciones sin continuidad (lo llama el cron del resumen diario). */
export const clientLinkSweepApp = {
  sweep: async (now?: Date): Promise<SweepResult> => expireStaleLinks(await appDb(), now),
  /** El cron pasa cada 15 minutos: el barrido corre una sola vez por día (reclamo de clave única) y se reintenta si algo falló. */
  sweepOncePerDay: async (claims: ReturnType<typeof createAdminClient>, now: Date = new Date()): Promise<OncePerDay<SweepResult>> =>
    runOncePerDay(claims, SWEEP_DAY_KEY_PREFIX, now, async () => expireStaleLinks(await appDb(), now), sweepIncomplete),
};

export type ClientLinkBotApp = typeof clientLinkBotApp;
