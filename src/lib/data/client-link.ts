/**
 * Cuenta única: vincula el WhatsApp con la cuenta del portal con una prueba (el código sale de la sesión de la cuenta y llega por el chat
 * desde ese número) y une las fichas de ese teléfono en la cuenta. docs: migración 0046.
 *
 * Flujo, con doble confirmación: createLinkCode (portal) → el cliente manda «Vincular mi cuenta: CÓDIGO» → askLink (el bot pregunta) →
 * answerLink VINCULAR (queda «confirmado por WhatsApp», confirmed_at; todavía no se mueve nada) → el portal muestra «Se va a unir el WhatsApp
 * •••• 1234» → confirmLink (POST autenticado de la cuenta, dentro de 30 min) → mergeIntoAccount. El teléfono sale SIEMPRE de wa_conversations
 * (nunca de un cuerpo que mande alguien) y solo se vincula un celular argentino completo (54 / 549 + 10 dígitos): la cola de 10 dígitos no
 * identifica a nadie porque otro país puede repetirla.
 *
 * REGLA DEL PROYECTO: las fichas de Fudo (source = 'fudo' o con fudo_customer_id) no se borran, no se unen ni cambian nombre, teléfono,
 * dirección o fudo_customer_id; sus pedidos de Fudo quedan donde están. De ellas solo salen puntos, saldo y lo de WhatsApp.
 * Las fichas de origen tampoco se borran ni se editan: quedan sin puntos ni saldo y NO vuelven a matchear por teléfono porque quien busca
 * por teléfono prefiere la cuenta con phone_verified_at (ver clientByPhone del Worker y findClientId). No tocan el teléfono de ninguna ficha.
 */
import { randomUUID } from "node:crypto";
import {
  LINK_ANSWER_WINDOW_MS, LINK_CODE_TTL_MS, LINK_CONFIRM_WINDOW_MS, LINK_STALE_DAYS, arSenderNumbers, arSenderTail, generateLinkCode,
  hashLinkCode, isLinkQuestionBody, isMissingLinkSchema, maskAccountEmail, sameWhatsappNumber, shortName,
} from "../clients/link-code.ts";
import { ForbiddenError, type Actor } from "./actor.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

export { isMissingLinkSchema };

const CODES_PER_HOUR = 5;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 60 * 60_000;
const MAX_SOURCES = 40;
const MAX_AUDIT_IDS = 1000;
const DAY_MS = 86_400_000;

/** Prefijo del code_hash de la unión pendiente que deja el registro con el link del bot: ningún hash real (hex) lo tiene, así que nadie puede canjearla como código. */
export const SIGNUP_LINK_PREFIX = "signup:";
export const SIGNUP_LINK_TTL_MS = 24 * 60 * 60_000;

export const LINK_REPLIES = {
  invalid: "No pude usar ese código. Generá uno nuevo desde tu perfil en el portal y mandalo de nuevo.",
  locked: "Hubo demasiados intentos con códigos que no sirven. Probá de nuevo más tarde.",
  phoneTaken: "Este WhatsApp ya está vinculado a otra cuenta. Si es tuyo, escribinos y lo resolvemos.",
  rejected: "Listo, no unimos nada. Si no reconocés esa cuenta, ignorá el código.",
  linked: "Listo, ya unimos este WhatsApp con tu cuenta. Tus puntos y tu saldo quedan en un solo lugar.",
  linkedForward: "Listo, vinculamos este WhatsApp con tu cuenta. Los puntos y el saldo viejos de ese número no se pasaron porque hace mucho que no tenía movimientos; de acá en adelante todo suma en tu cuenta.",
  expired: "La vinculación venció. Generá un código nuevo desde tu perfil en el portal.",
  unavailable: "No pude vincular tu cuenta en este momento. Probá de nuevo en un rato.",
  unsupported: "Por ahora solo podemos vincular celulares de Argentina. Escribile al local y lo resolvemos.",
  fudoMismatch: "No pudimos vincular esa cuenta con este WhatsApp. Escribile al local y lo resolvemos.",
  alreadyLinked: "Tu cuenta ya tiene un WhatsApp vinculado. Desvinculalo desde tu perfil en el portal (o escribiendo DESVINCULAR desde ese número) y probá de nuevo.",
  unlinked: "Listo, desvinculamos este WhatsApp de tu cuenta. Tus puntos y tu saldo siguen en la cuenta.",
  notLinked: "Este WhatsApp no está vinculado a ninguna cuenta.",
} as const;

const askText = (name: string, email: string) =>
  `Vas a unir este WhatsApp con la cuenta de ${shortName(name)} (${maskAccountEmail(email)}). Los puntos, el saldo y los pedidos de este WhatsApp van a pasar a esa cuenta. ` +
  "Si no generaste ese código recién en el portal, respondé NO. El local nunca te pide este código por un premio ni por una promoción. Para seguir, respondé VINCULAR.";

const confirmedText = (portalUrl?: string) =>
  `Listo, falta un último paso: entrá a tu perfil en el portal${portalUrl ? ` (${portalUrl})` : ""} y confirmá la vinculación. Si no la confirmás en 30 minutos, se cancela.`;

const iso = (d: Date): string => d.toISOString();

// --- Alta del código y estado (portal) ---

export type CreateCodeResult =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; reason: "rate" | "no_client" | "unavailable" | "already_linked" };

export interface LinkOptions {
  /** Secreto del servidor con el que se firma el hash del código. */
  secret: string;
  now?: () => Date;
  random?: (n: number) => Uint8Array;
  /** Dirección del perfil en el portal (para decirle al cliente dónde terminar); sin ella el bot no pone enlace. */
  portalUrl?: string;
}

export interface MergeOptions {
  now?: () => Date;
}

async function ownClient(db: SqlDatabase, actor: Actor): Promise<{ id: string } | null> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  return db.prepare("SELECT id FROM clients WHERE user_id = ? AND is_anonymous = 0").bind(actor.userId).first<{ id: string }>();
}

/** Código nuevo para la cuenta de la sesión: invalida los anteriores y respeta el tope por hora. El código en claro solo se devuelve acá. */
export async function createLinkCode(db: SqlDatabase, actor: Actor, opts: LinkOptions): Promise<CreateCodeResult> {
  const client = await ownClient(db, actor);
  if (!client) return { ok: false, reason: "no_client" };
  const now = (opts.now ?? (() => new Date()))();
  try {
    const verified = await db.prepare("SELECT phone_verified_at AS v FROM clients WHERE id = ?").bind(client.id).first<{ v: string | null }>();
    if (verified?.v) return { ok: false, reason: "already_linked" };
    const recent = await db
      .prepare("SELECT COUNT(*) AS n FROM client_link_codes WHERE client_id = ? AND created_at > ? AND code_hash NOT LIKE 'signup:%'")
      .bind(client.id, iso(new Date(now.getTime() - 60 * 60_000)))
      .first<{ n: number }>();
    if (Number(recent?.n ?? 0) >= CODES_PER_HOUR) return { ok: false, reason: "rate" };
    const code = generateLinkCode(opts.random);
    const expiresAt = iso(new Date(now.getTime() + LINK_CODE_TTL_MS));
    await db.batch([
      db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE client_id = ? AND used_at IS NULL").bind(iso(now), client.id),
      db
        .prepare("INSERT INTO client_link_codes (id, client_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(randomUUID(), client.id, await hashLinkCode(code, opts.secret), iso(now), expiresAt),
    ]);
    return { ok: true, code, expiresAt };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { ok: false, reason: "unavailable" };
    throw error;
  }
}

export interface LinkStatus {
  /** false si la migración 0046 todavía no está aplicada: el portal no muestra la vinculación. */
  available: boolean;
  clientNumber: number | null;
  linked: boolean;
  /** Teléfono verificado (el portal lo muestra enmascarado), null si no está vinculado. */
  phone: string | null;
  /** El cliente ya respondió VINCULAR en WhatsApp y falta que la cuenta confirme en el portal (30 min). */
  pending: { phone: string } | null;
}

export interface LinkStatusOptions extends MergeOptions {
  /** Se llama cuando este estado completó la unión pendiente del alta (avisos al WhatsApp y al mail). Un fallo no rompe el estado. */
  onLinked?: (result: Extract<ConfirmResult, { kind: "linked" }>) => Promise<void>;
}

/** Marca que la contraseña del alta se invalidó al confirmar el mail: sin la marca un reintento no une (hasta entonces quien se registró aún la conoce). */
export async function markSignupInvalidated(db: SqlDatabase, userId: string): Promise<void> {
  const client = await db.prepare("SELECT id FROM clients WHERE user_id = ? AND is_anonymous = 0").bind(userId).first<{ id: string }>();
  if (client) await db.prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, NULL, 'cliente.alta_clave_invalidada', ?)").bind(randomUUID(), userId, JSON.stringify({ cuenta: client.id })).run();
}

/** Estado de la cuenta de la sesión. Sin la migración 0046: sin número y sin vincular. */
export async function linkStatus(db: SqlDatabase, actor: Actor, opts: LinkStatusOptions = {}): Promise<LinkStatus> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  const now = (opts.now ?? (() => new Date()))();
  try {
    // Una unión del alta que falló por un error pasajero queda pendiente: se reintenta acá (solo con el mail confirmado y sin vencer; es idempotente).
    const retried = await completeSignupLink(db, actor.userId, { ...opts, requireInvalidated: true }).catch((error: unknown) => {
      console.error("[vinculación] reintento de la unión del alta", error instanceof Error ? error.message.slice(0, 200) : "error");
      return null;
    });
    if (retried?.kind === "linked" && !retried.replayed) await opts.onLinked?.(retried).catch(() => undefined);
    const row = await db
      .prepare("SELECT id, client_number, phone, phone_verified_at FROM clients WHERE user_id = ? AND is_anonymous = 0")
      .bind(actor.userId)
      .first<{ id: string; client_number: number | null; phone: string | null; phone_verified_at: string | null }>();
    const linked = Boolean(row?.phone_verified_at);
    let pending: LinkStatus["pending"] = null;
    if (row && !linked) {
      const wait = await db
        .prepare(
          `SELECT c.client_phone AS phone FROM client_link_codes k JOIN wa_conversations c ON c.id = k.conversation_id
           WHERE k.client_id = ? AND k.confirmed_at IS NOT NULL AND k.used_at IS NULL AND k.confirmed_at > ? AND k.code_hash NOT LIKE 'signup:%'
           ORDER BY k.confirmed_at DESC LIMIT 1`,
        )
        .bind(row.id, iso(new Date(now.getTime() - LINK_CONFIRM_WINDOW_MS)))
        .first<{ phone: string }>();
      pending = wait ? { phone: wait.phone } : null;
    }
    return { available: true, clientNumber: row?.client_number ?? null, linked, phone: linked ? row?.phone ?? null : null, pending };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { available: false, clientNumber: null, linked: false, phone: null, pending: null };
    throw error;
  }
}

// --- Bot: pregunta y respuesta ---

export type AskResult =
  | { kind: "asked"; reply: string }
  | { kind: "invalid" | "locked" | "phone_taken" | "unavailable" | "unsupported" | "fudo_mismatch" | "already_linked"; reply: string };

interface ConversationRow { id: string; client_phone: string }
interface CodeRow {
  id: string; client_id: string; expires_at: string; conversation_id: string | null; used_at: string | null; asked_at: string | null;
  confirmed_at: string | null; outcome: string | null;
}

async function conversationOf(db: SqlDatabase, id: string): Promise<ConversationRow | null> {
  return db.prepare("SELECT id, client_phone FROM wa_conversations WHERE id = ?").bind(id).first<ConversationRow>();
}

async function isLocked(db: SqlDatabase, conversationId: string, now: Date): Promise<boolean> {
  const row = await db
    .prepare("SELECT failures, window_start FROM client_link_attempts WHERE conversation_id = ?")
    .bind(conversationId)
    .first<{ failures: number; window_start: string }>();
  return Boolean(row && row.window_start > iso(new Date(now.getTime() - FAILURE_WINDOW_MS)) && row.failures >= MAX_FAILURES);
}

async function recordFailure(db: SqlDatabase, conversationId: string, now: Date): Promise<void> {
  const since = iso(new Date(now.getTime() - FAILURE_WINDOW_MS));
  await db
    .prepare(
      `INSERT INTO client_link_attempts (conversation_id, failures, window_start) VALUES (?, 1, ?)
       ON CONFLICT (conversation_id) DO UPDATE SET
         failures = CASE WHEN window_start > ? THEN failures + 1 ELSE 1 END,
         window_start = CASE WHEN window_start > ? THEN window_start ELSE excluded.window_start END`,
    )
    .bind(conversationId, iso(now), since, since)
    .run();
}

const invalid = async (db: SqlDatabase, conversationId: string, now: Date): Promise<AskResult> => {
  await recordFailure(db, conversationId, now);
  return { kind: "invalid", reply: LINK_REPLIES.invalid };
};

interface AccountRow {
  name: string; email: string; phone: string | null; source: string; fudo_customer_id: number | null; phone_verified_at: string | null;
}

const isFudoAccount = (a: Pick<AccountRow, "source" | "fudo_customer_id">): boolean => a.source === "fudo" || a.fudo_customer_id !== null;

/** Una cuenta atada a Fudo solo se vincula si el WhatsApp probado es el teléfono que tiene registrado (por él se ató el id de Fudo). */
async function fudoPhoneMismatch(db: SqlDatabase, a: Pick<AccountRow, "source" | "fudo_customer_id" | "phone"> & { id: string }, senderPhone: string): Promise<boolean> {
  if (!isFudoAccount(a)) return false;
  // El teléfono de la cuenta es editable: si existe la ficha de Fudo con ese id, manda el teléfono de esa ficha.
  const origin = a.fudo_customer_id === null
    ? null
    : await db.prepare("SELECT phone FROM clients WHERE fudo_customer_id = ? AND source = 'fudo' AND id <> ? LIMIT 1").bind(a.fudo_customer_id, a.id).first<{ phone: string | null }>();
  return !sameWhatsappNumber(origin ? origin.phone : a.phone, senderPhone);
}

async function phoneTakenByOther(db: SqlDatabase, tail: string, accountId: string): Promise<boolean> {
  return Boolean(await db.prepare("SELECT id FROM clients WHERE phone_digits = ? AND phone_verified_at IS NOT NULL AND id <> ? LIMIT 1").bind(tail, accountId).first());
}

/**
 * Paso a): el cliente mandó un código desde esta conversación. Se valida (número argentino completo, hash, vigencia, uso, un solo chat por
 * código, cuenta de Fudo, WhatsApp ya vinculado), se guarda a qué conversación se le preguntó y se devuelve la pregunta. Repetir el mismo
 * mensaje devuelve la misma pregunta (reintentos de la cola). Un código inválido o ajeno responde siempre lo mismo.
 */
export async function askLink(db: SqlDatabase, input: { conversationId: string; code: string }, opts: LinkOptions): Promise<AskResult> {
  const now = (opts.now ?? (() => new Date()))();
  try {
    const conversation = await conversationOf(db, input.conversationId);
    if (!conversation) return { kind: "invalid", reply: LINK_REPLIES.invalid };
    const tail = arSenderTail(conversation.client_phone);
    if (!tail) return { kind: "unsupported", reply: LINK_REPLIES.unsupported };
    if (await isLocked(db, conversation.id, now)) return { kind: "locked", reply: LINK_REPLIES.locked };

    const row = await db.prepare("SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, confirmed_at, outcome FROM client_link_codes WHERE code_hash = ?").bind(await hashLinkCode(input.code, opts.secret)).first<CodeRow>();
    if (!row || row.used_at || row.expires_at <= iso(now) || (row.conversation_id && row.conversation_id !== conversation.id)) {
      return invalid(db, conversation.id, now);
    }
    const account = await db
      .prepare(
        `SELECT c.name AS name, u.email AS email, c.phone AS phone, c.source AS source, c.fudo_customer_id AS fudo_customer_id, c.phone_verified_at AS phone_verified_at
         FROM clients c JOIN "user" u ON u.id = c.user_id WHERE c.id = ? AND c.is_anonymous = 0`,
      )
      .bind(row.client_id)
      .first<AccountRow>();
    if (!account) return invalid(db, conversation.id, now);

    if (account.phone_verified_at) return { kind: "already_linked", reply: LINK_REPLIES.alreadyLinked };
    if (await fudoPhoneMismatch(db, { ...account, id: row.client_id }, conversation.client_phone)) {
      await db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE id = ? AND used_at IS NULL").bind(iso(now), row.id).run();
      return { kind: "fudo_mismatch", reply: LINK_REPLIES.fudoMismatch };
    }
    if (await phoneTakenByOther(db, tail, row.client_id)) return { kind: "phone_taken", reply: LINK_REPLIES.phoneTaken };

    const claimed = await db
      .prepare("UPDATE client_link_codes SET conversation_id = ?, asked_at = COALESCE(asked_at, ?) WHERE id = ? AND used_at IS NULL AND (conversation_id IS NULL OR conversation_id = ?)")
      .bind(conversation.id, iso(now), row.id, conversation.id)
      .run();
    if (claimed.meta.changes !== 1) return invalid(db, conversation.id, now);
    return { kind: "asked", reply: row.confirmed_at ? confirmedText(opts.portalUrl) : askText(account.name, account.email) };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
    throw error;
  }
}

export type AnswerResult =
  | { kind: "none" }
  | { kind: "confirmed" | "linked" | "rejected" | "expired" | "phone_taken" | "unavailable" | "unsupported"; reply: string; replayed?: boolean };

/** ¿Lo último que dijo el bot en la conversación (desde la pregunta) es la pregunta de vinculación o su recordatorio? */
async function lastOutboundIsQuestion(db: SqlDatabase, conversationId: string, askedAt: string): Promise<boolean> {
  const last = await db
    .prepare("SELECT body, created_at FROM wa_messages WHERE conversation_id = ? AND direction = 'out' ORDER BY created_at DESC LIMIT 1")
    .bind(conversationId)
    .first<{ body: string | null; created_at: string }>();
  return Boolean(last && last.created_at >= askedAt && isLinkQuestionBody(last.body));
}

/**
 * ¿La conversación tiene una vinculación preguntada hace menos de 10 minutos, sin confirmar ni resolver y cuya pregunta (o recordatorio) es lo
 * último que dijo el bot? Separa este VINCULAR/NO del SÍ que confirma un pedido: si el bot dijo otra cosa después, la pregunta ya no es la última.
 */
export async function pendingLinkQuestion(db: SqlDatabase, conversationId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT asked_at, expires_at FROM client_link_codes WHERE conversation_id = ? AND asked_at IS NOT NULL AND used_at IS NULL AND confirmed_at IS NULL
         ORDER BY asked_at DESC LIMIT 1`,
      )
      .bind(conversationId)
      .first<{ asked_at: string; expires_at: string }>();
    if (!row) return false;
    if (row.expires_at <= iso(now) || row.asked_at <= iso(new Date(now.getTime() - LINK_ANSWER_WINDOW_MS))) return false;
    return await lastOutboundIsQuestion(db, conversationId, row.asked_at);
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return false;
    throw error;
  }
}

/** Paso b): VINCULAR deja la vinculación confirmada por WhatsApp (la unión la ejecuta el portal); NO no une nada. Idempotente ante reintentos. */
export async function answerLink(db: SqlDatabase, input: { conversationId: string; answer: "yes" | "no" }, opts: Partial<LinkOptions> = {}): Promise<AnswerResult> {
  const now = (opts.now ?? (() => new Date()))();
  try {
    const conversation = await conversationOf(db, input.conversationId);
    if (!conversation) return { kind: "none" };
    const row = await db
      .prepare(`SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, confirmed_at, outcome FROM client_link_codes WHERE conversation_id = ? AND asked_at IS NOT NULL ORDER BY asked_at DESC LIMIT 1`)
      .bind(conversation.id)
      .first<CodeRow>();
    if (!row?.asked_at) return { kind: "none" };
    const fresh = row.asked_at > iso(new Date(now.getTime() - LINK_ANSWER_WINDOW_MS));
    if (row.used_at) {
      if (!fresh || !row.outcome) return { kind: "none" };
      return { kind: row.outcome === "linked" ? "linked" : "rejected", reply: row.outcome === "linked" ? LINK_REPLIES.linked : LINK_REPLIES.rejected, replayed: true };
    }
    if (row.confirmed_at && input.answer === "yes") return { kind: "confirmed", reply: confirmedText(opts.portalUrl), replayed: true };
    if (!fresh || row.expires_at <= iso(now)) return { kind: "expired", reply: LINK_REPLIES.expired };
    if (!(await lastOutboundIsQuestion(db, conversation.id, row.asked_at))) return { kind: "none" };

    if (input.answer === "no") {
      await db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE id = ? AND used_at IS NULL").bind(iso(now), row.id).run();
      return { kind: "rejected", reply: LINK_REPLIES.rejected };
    }
    const tail = arSenderTail(conversation.client_phone);
    if (!tail) return { kind: "unsupported", reply: LINK_REPLIES.unsupported };
    if (await phoneTakenByOther(db, tail, row.client_id)) return { kind: "phone_taken", reply: LINK_REPLIES.phoneTaken };
    await db.prepare("UPDATE client_link_codes SET confirmed_at = ? WHERE id = ? AND used_at IS NULL AND confirmed_at IS NULL").bind(iso(now), row.id).run();
    return { kind: "confirmed", reply: confirmedText(opts.portalUrl) };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
    throw error;
  }
}

// --- Portal: confirmar, cancelar y desvincular ---

export type ConfirmResult =
  | { kind: "linked"; skippedOld: number; phone: string; accountName?: string; replayed?: boolean }
  | { kind: "none" | "expired" | "phone_taken" | "unavailable" | "already_linked" | "fudo_mismatch" | "unsupported" };

/**
 * POST autenticado de la cuenta: ejecuta la unión del código que el cliente ya confirmó por WhatsApp. Vale 30 minutos desde esa confirmación y
 * solo para el código de ESTA cuenta (nunca se elige una conversación ni un teléfono desde el portal).
 */
export async function confirmLink(db: SqlDatabase, actor: Actor, opts: MergeOptions = {}): Promise<ConfirmResult> {
  const client = await ownClient(db, actor);
  if (!client) return { kind: "none" };
  const now = (opts.now ?? (() => new Date()))();
  try {
    const row = await db
      .prepare(
        `SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, confirmed_at, outcome FROM client_link_codes WHERE client_id = ? AND confirmed_at IS NOT NULL AND used_at IS NULL AND code_hash NOT LIKE 'signup:%' ORDER BY confirmed_at DESC LIMIT 1`,
      )
      .bind(client.id)
      .first<CodeRow>();
    if (!row?.confirmed_at || !row.conversation_id) return { kind: "none" };
    if (row.confirmed_at <= iso(new Date(now.getTime() - LINK_CONFIRM_WINDOW_MS))) {
      await db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE id = ? AND used_at IS NULL").bind(iso(now), row.id).run();
      return { kind: "expired" };
    }
    const conversation = await conversationOf(db, row.conversation_id);
    if (!conversation) return { kind: "none" };
    return await mergeIntoAccount(db, { codeId: row.id, destId: client.id, conversation }, now);
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable" };
    throw error;
  }
}

/**
 * Corre al confirmar el correo: ejecuta la unión que dejó el registro con el link del bot (el teléfono lo probó el token firmado). Nunca antes de
 * que el correo esté confirmado. Si la unión no se puede hacer (otra cuenta ya tiene el número, Fudo, vencida) la fila queda rechazada.
 */
/** Últimos 4 dígitos del WhatsApp que se unirá a la cuenta con ese email al confirmarlo (unión pendiente del alta con el link del bot); null si no hay. */
export async function pendingSignupLast4(db: SqlDatabase, email: string, now: Date = new Date()): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT c.client_phone AS phone FROM client_link_codes k JOIN clients cl ON cl.id = k.client_id JOIN "user" u ON u.id = cl.user_id
       JOIN wa_conversations c ON c.id = k.conversation_id
       WHERE u.email = ? AND k.code_hash LIKE 'signup:%' AND k.used_at IS NULL AND k.expires_at > ? ORDER BY k.created_at DESC LIMIT 1`,
    )
    .bind(email, iso(now))
    .first<{ phone: string }>();
  const digits = row?.phone.replace(/\D/g, "") ?? "";
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export async function completeSignupLink(db: SqlDatabase, userId: string, opts: MergeOptions & { requireInvalidated?: boolean } = {}): Promise<ConfirmResult> {
  const now = (opts.now ?? (() => new Date()))();
  try {
    const verified = await db.prepare(`SELECT emailVerified AS v FROM "user" WHERE id = ?`).bind(userId).first<{ v: number | boolean | null }>();
    if (!verified?.v) return { kind: "none" };
    const client = await db.prepare("SELECT id FROM clients WHERE user_id = ? AND is_anonymous = 0").bind(userId).first<{ id: string }>();
    if (!client) return { kind: "none" };
    // Un reintento solo une si quedó registrado que la contraseña del alta se invalidó al confirmar el mail.
    if (opts.requireInvalidated && !(await db.prepare("SELECT 1 AS n FROM audit_log WHERE action = 'cliente.alta_clave_invalidada' AND json_extract(detail, '$.cuenta') = ? LIMIT 1").bind(client.id).first())) return { kind: "none" };
    const row = await db
      .prepare(
        `SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, confirmed_at, outcome FROM client_link_codes
         WHERE client_id = ? AND code_hash LIKE 'signup:%' AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(client.id)
      .first<CodeRow>();
    if (!row) return { kind: "none" };
    const reject = () => db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE id = ? AND used_at IS NULL").bind(iso(now), row.id).run();
    const conversation = row.conversation_id ? await conversationOf(db, row.conversation_id) : null;
    if (!conversation || row.expires_at <= iso(now)) {
      await reject();
      return { kind: "expired" };
    }
    const result = await mergeIntoAccount(db, { codeId: row.id, destId: client.id, conversation }, now);
    if (result.kind !== "linked") await reject();
    return result;
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable" };
    throw error;
  }
}

/** La cuenta cancela la vinculación pendiente: el código queda gastado y no se une nada. */
export async function cancelLink(db: SqlDatabase, actor: Actor, opts: MergeOptions = {}): Promise<{ ok: boolean }> {
  const client = await ownClient(db, actor);
  if (!client) return { ok: false };
  const now = (opts.now ?? (() => new Date()))();
  try {
    await db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE client_id = ? AND used_at IS NULL").bind(iso(now), client.id).run();
    return { ok: true };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { ok: false };
    throw error;
  }
}

/** Las altas con el link del bot que quedaron esperando el mail de OTRA ficha con ese número ya no valen: la cuenta que se une primero se lleva el número. */
export function rejectPendingSignups(db: SqlDatabase, withNine: string, withoutNine: string, at: string, exceptCodeId: string | null): SqlStatement {
  return db
    .prepare(
      `UPDATE client_link_codes SET used_at = ?, outcome = 'rejected'
       WHERE code_hash LIKE 'signup:%' AND used_at IS NULL AND (? IS NULL OR id <> ?)
         AND conversation_id IN (SELECT id FROM wa_conversations WHERE client_phone IN (?, ?))`,
    )
    .bind(at, exceptCodeId, exceptCodeId, withNine, withoutNine);
}

/** Limpia la verificación y suelta las conversaciones de la cuenta. No devuelve los puntos ya unidos: eso lo hace el admin con revertLink (client-link-revert.ts). */
async function releaseWhatsapp(
  db: SqlDatabase, clientId: string, actorId: string | null, via: "portal" | "whatsapp" | "vencimiento", now: Date, expectVerifiedAt?: string,
): Promise<void> {
  const account = await db.prepare("SELECT phone, phone_verified_at FROM clients WHERE id = ?").bind(clientId).first<{ phone: string | null; phone_verified_at: string | null }>();
  const tail = account?.phone ? arSenderTail(account.phone) : null;
  const [withNine, withoutNine] = tail ? arSenderNumbers(tail) : ["", ""];
  // El teléfono del perfil lo escribe el cliente: sin verificarlo, no puede tocar las altas de ese número.
  const linked = await db.prepare("SELECT client_phone FROM wa_conversations WHERE client_id = ?").bind(clientId).all<{ client_phone: string }>();
  const proven = new Set([...(account?.phone_verified_at ? [tail] : []), ...linked.results.map((c) => arSenderTail(c.client_phone))].filter((t) => t !== null));
  await db.batch([
    // Si la vinculación cambió desde que se leyó, el lote entero falla y no pisa la nueva.
    ...(expectVerifiedAt === undefined ? [] : [db.prepare(GUARD("(SELECT phone_verified_at FROM clients WHERE id = ?) = ?")).bind(clientId, expectVerifiedAt)]),
    db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE client_id = ? AND used_at IS NULL").bind(iso(now), clientId),
    // Sin esto, el link de alta de otra ficha con este número se confirmaría después y se llevaría el número recién liberado.
    ...[...proven].map((t) => rejectPendingSignups(db, ...arSenderNumbers(t), iso(now), null)),
    // Antes de soltar las conversaciones: el alta con el link del bot reconoce el número por ellas (sin guardar el teléfono).
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, NULL, 'cliente.desvinculo_whatsapp', json_object('cuenta', ?, 'via', ?, 'conversaciones',
           json((SELECT json_group_array(id) FROM wa_conversations WHERE client_id = ? OR (client_phone IN (?, ?) AND (SELECT phone_verified_at FROM clients WHERE id = ?) IS NOT NULL)))))`,
      )
      .bind(randomUUID(), actorId, clientId, via, clientId, withNine, withoutNine, clientId),
    db.prepare("UPDATE wa_conversations SET client_id = NULL WHERE client_id = ?").bind(clientId),
    db.prepare("UPDATE clients SET phone_verified_at = NULL WHERE id = ?").bind(clientId),
  ]);
}

/** Desvincular desde el perfil (la cuenta de la sesión). */
export async function unlinkAccount(db: SqlDatabase, actor: Actor, opts: MergeOptions = {}): Promise<{ ok: boolean }> {
  const client = await ownClient(db, actor);
  if (!client || actor.kind !== "cliente") return { ok: false };
  try {
    await releaseWhatsapp(db, client.id, actor.userId, "portal", (opts.now ?? (() => new Date()))());
    return { ok: true };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { ok: false };
    throw error;
  }
}

/**
 * Desvincula una cuenta cuyo WhatsApp lleva más de 180 días sin movimientos (el número pudo pasar a otra persona). Solo actúa si
 * `phone_verified_at` sigue siendo `verifiedAt`; los puntos y el saldo quedan en la cuenta.
 */
export async function expireStaleLink(db: SqlDatabase, clientId: string, verifiedAt: string, opts: MergeOptions = {}): Promise<{ ok: boolean }> {
  try {
    await releaseWhatsapp(db, clientId, null, "vencimiento", (opts.now ?? (() => new Date()))(), verifiedAt);
    return { ok: true };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { ok: false };
    throw error;
  }
}

export type UnlinkByConversationResult = { kind: "unlinked" | "not_linked" | "unsupported" | "unavailable"; reply: string };

/** DESVINCULAR por WhatsApp: el remitente (su número lo verifica Meta) desvincula la cuenta que tiene ESE número verificado, nada más. */
export async function unlinkByConversation(db: SqlDatabase, conversationId: string, opts: MergeOptions = {}): Promise<UnlinkByConversationResult> {
  try {
    const conversation = await conversationOf(db, conversationId);
    const tail = conversation ? arSenderTail(conversation.client_phone) : null;
    if (!conversation || !tail) return { kind: "unsupported", reply: LINK_REPLIES.unsupported };
    const account = await db
      .prepare("SELECT id, user_id FROM clients WHERE phone_digits = ? AND phone_verified_at IS NOT NULL AND user_id IS NOT NULL LIMIT 1")
      .bind(tail)
      .first<{ id: string; user_id: string }>();
    if (!account) return { kind: "not_linked", reply: LINK_REPLIES.notLinked };
    await releaseWhatsapp(db, account.id, account.user_id, "whatsapp", (opts.now ?? (() => new Date()))());
    return { kind: "unlinked", reply: LINK_REPLIES.unlinked };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
    throw error;
  }
}

// --- Unión de fichas ---

interface SourceRow {
  id: string; source: string; fudo_customer_id: number | null; unsubscribed_at: string | null; phone: string | null;
  total_points: number; credit_cents: number; via_conv: number;
}

const TIER_NAMES = ["Bronce", "Plata", "Oro", "Platino"] as const;

/** Umbrales de nivel (global_config.niveles_lealtad o los de siempre) como 4 pares fijos (desde, nombre) de mayor a menor. */
export async function tierParams(db: SqlDatabase): Promise<Array<string | number>> {
  let tiers = [{ nombre: "Bronce", desde: 0 }, { nombre: "Plata", desde: 150 }, { nombre: "Oro", desde: 300 }, { nombre: "Platino", desde: 500 }];
  try {
    const row = await db.prepare("SELECT value FROM global_config WHERE key = 'niveles_lealtad'").first<{ value: string }>();
    const raw: unknown = row ? JSON.parse(row.value) : null;
    if (Array.isArray(raw)) {
      const parsed = raw
        .map((n) => ({ nombre: String((n as { nombre?: unknown }).nombre), desde: Number((n as { desde?: unknown }).desde) }))
        .filter((t) => (TIER_NAMES as readonly string[]).includes(t.nombre) && Number.isFinite(t.desde));
      if (parsed.length > 0) tiers = parsed;
    }
  } catch {
    // Configuración ilegible: se usan los niveles por defecto.
  }
  const sorted = [...tiers].sort((a, b) => b.desde - a.desde).slice(0, 4);
  while (sorted.length < 4) sorted.push({ nombre: "Bronce", desde: Number.MAX_SAFE_INTEGER });
  return sorted.flatMap((t) => [t.desde, t.nombre]);
}

/** Nivel de un total de puntos con los mismos pares (desde, nombre) que usa el SQL de la unión. */
export function tierFor(points: number, params: ReadonlyArray<string | number>): string {
  for (let i = 0; i < params.length; i += 2) if (points >= Number(params[i])) return String(params[i + 1]);
  return "Bronce";
}

/** Falla el db.batch entero (JSON mal formado) si la condición no se cumple: así cada guarda deja todo sin aplicar. */
export const GUARD = (cond: string) => `SELECT json(CASE WHEN ${cond} THEN '1' ELSE 'x' END)`;

const ids = (rows: ReadonlyArray<{ id: string }>): string[] => rows.slice(0, MAX_AUDIT_IDS).map((r) => r.id);

/** Fichas sin cuenta de ESE número: por phone_digits, con phone_digits NULL (se compara el número entero acá) o a las que apunta una conversación del número. */
async function sourcesOf(db: SqlDatabase, destId: string, conversation: ConversationRow, tail: string): Promise<SourceRow[]> {
  const [withNine, withoutNine] = arSenderNumbers(tail);
  const { results } = await db
    .prepare(
      `SELECT id, source, fudo_customer_id, unsubscribed_at, phone, total_points, credit_cents,
         (id IN (SELECT client_id FROM wa_conversations WHERE client_id IS NOT NULL AND client_phone IN (?, ?))) AS via_conv
       FROM clients
       WHERE id <> ? AND is_anonymous = 0 AND user_id IS NULL AND account_closed_at IS NULL
         AND (phone_digits = ?
           OR (phone_digits IS NULL AND phone IS NOT NULL
               AND substr(replace(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', ''), ')', ''), -10) = ?)
           OR id IN (SELECT client_id FROM wa_conversations WHERE client_id IS NOT NULL AND client_phone IN (?, ?)))
       LIMIT ?`,
    )
    .bind(withNine, withoutNine, destId, tail, tail, withNine, withoutNine, MAX_SOURCES + 1)
    .all<SourceRow>();
  return results.filter((r) => r.via_conv === 1 || sameWhatsappNumber(r.phone, conversation.client_phone));
}

/** Última actividad (pedido o asiento) de cada ficha; '' si no tiene ninguna. */
async function lastActivity(db: SqlDatabase, sourceIds: string[]): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT c.id AS id,
         max(coalesce((SELECT max(created_at) FROM orders WHERE client_id = c.id), ''),
             coalesce((SELECT max(created_at) FROM points_ledger WHERE client_id = c.id), ''),
             coalesce((SELECT max(created_at) FROM credit_ledger WHERE client_id = c.id), '')) AS last_at
       FROM clients c WHERE c.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(sourceIds))
    .all<{ id: string; last_at: string }>();
  return new Map(results.map((r) => [r.id, r.last_at]));
}

interface MovedRows {
  points: string[]; credit: string[]; orders: string[];
  /** Por tipo, id → ficha de la que salió: sin esto no se sabe a quién devolver cada fila cuando se unen varias fichas. */
  mapa: Record<"puntos" | "saldo" | "pedidos" | "reclamos" | "pagos", Record<string, string>>;
  /** Alguna lista pasó el tope de la auditoría: la reversa no tendría todas las filas y se niega. */
  truncado: boolean;
}

async function movedRows(db: SqlDatabase, moveIds: string): Promise<MovedRows> {
  let truncado = false;
  const q = async (sql: string): Promise<Array<{ id: string; client_id: string }>> => {
    const rows = (await db.prepare(sql).bind(moveIds).all<{ id: string; client_id: string }>()).results;
    if (rows.length > MAX_AUDIT_IDS) truncado = true;
    return rows.slice(0, MAX_AUDIT_IDS);
  };
  const points = await q("SELECT id, client_id FROM points_ledger WHERE client_id IN (SELECT value FROM json_each(?)) LIMIT 1001");
  const credit = await q("SELECT id, client_id FROM credit_ledger WHERE client_id IN (SELECT value FROM json_each(?)) LIMIT 1001");
  const orders = await q("SELECT id, client_id FROM orders WHERE channel = 'whatsapp' AND client_id IN (SELECT value FROM json_each(?)) LIMIT 1001");
  const reclamos = await q("SELECT id, client_id FROM reclamos WHERE client_id IN (SELECT value FROM json_each(?)) LIMIT 1001");
  const pagos = await q("SELECT id, client_id FROM payment_intents WHERE client_id IN (SELECT value FROM json_each(?)) LIMIT 1001");
  const map = (rows: Array<{ id: string; client_id: string }>) => Object.fromEntries(rows.map((r) => [r.id, r.client_id]));
  return {
    points: ids(points), credit: ids(credit), orders: ids(orders), truncado,
    mapa: { puntos: map(points), saldo: map(credit), pedidos: map(orders), reclamos: map(reclamos), pagos: map(pagos) },
  };
}

/**
 * Une las fichas sin cuenta de ESE número en la ficha de la cuenta, en un solo db.batch con guardas (si una falla, nada queda a medias).
 * Destino = ficha de la cuenta. Origen = fichas con user_id NULL, no anónimas ni de una cuenta dada de baja, con ese número completo. Una ficha
 * que ya tiene OTRA cuenta (vínculo viejo) no se toca: solo la conversación se apunta a la cuenta verificada. Una ficha sin actividad hace más
 * de LINK_STALE_DAYS (número reciclado) no se mueve: se vincula hacia adelante. La auditoría guarda ids y totales para poder revertir a mano.
 */
async function mergeIntoAccount(db: SqlDatabase, input: { codeId: string; destId: string; conversation: ConversationRow }, now: Date): Promise<ConfirmResult> {
  const { codeId, destId, conversation } = input;
  const tail = arSenderTail(conversation.client_phone);
  if (!tail) return { kind: "unsupported" };
  const dest = await db
    .prepare(
      `SELECT c.id AS id, c.user_id AS user_id, c.name AS name, c.phone AS phone, c.source AS source, c.fudo_customer_id AS fudo_customer_id,
         c.phone_verified_at AS phone_verified_at
       FROM clients c WHERE c.id = ? AND c.is_anonymous = 0`,
    )
    .bind(destId)
    .first<Omit<AccountRow, "email"> & { id: string; user_id: string | null }>();
  if (!dest?.user_id) return { kind: "expired" };
  if (dest.phone_verified_at) return { kind: "already_linked" };
  if (await fudoPhoneMismatch(db, dest, conversation.client_phone)) return { kind: "fudo_mismatch" };
  if (await phoneTakenByOther(db, tail, destId)) return { kind: "phone_taken" };

  const found = await sourcesOf(db, destId, conversation, tail);
  if (found.length > MAX_SOURCES) return { kind: "unavailable" };
  const cutoff = iso(new Date(now.getTime() - LINK_STALE_DAYS * DAY_MS));
  const last = await lastActivity(db, found.map((s) => s.id));
  const isStale = (s: SourceRow): boolean => {
    const at = last.get(s.id) ?? "";
    return at !== "" && at < cutoff;
  };
  const moving = found.filter((s) => !isStale(s));
  const stale = found.filter(isStale);
  const allIds = JSON.stringify(found.map((s) => s.id));
  const moveIds = JSON.stringify(moving.map((s) => s.id));
  const tiers = await tierParams(db);
  const at = iso(now);
  const moved = await movedRows(db, moveIds);
  const [withNine, withoutNine] = arSenderNumbers(tail);
  const chatOwner = await db.prepare("SELECT client_id FROM wa_conversations WHERE id = ?").bind(conversation.id).first<{ client_id: string | null }>();
  // A esta ficha vuelven las conversaciones del número si se deshace la unión.
  const principal = moving.find((s) => s.id === chatOwner?.client_id)?.id ?? moving[0]?.id ?? null;

  const statements: SqlStatement[] = [
    db.prepare(GUARD("EXISTS (SELECT 1 FROM client_link_codes WHERE id = ? AND used_at IS NULL AND confirmed_at IS NOT NULL)")).bind(codeId),
    db.prepare(GUARD("EXISTS (SELECT 1 FROM clients WHERE id = ? AND user_id IS NOT NULL)")).bind(destId),
    db.prepare(GUARD(`NOT EXISTS (SELECT 1 FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND user_id IS NOT NULL)`)).bind(allIds),
    db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'linked' WHERE id = ? AND used_at IS NULL").bind(at, codeId),
    rejectPendingSignups(db, withNine, withoutNine, at, codeId),
    // Los triggers de saldo solo corren en INSERT: al mover filas por UPDATE los totales se trasladan a mano.
    db
      .prepare(
        `UPDATE clients SET
           total_points = total_points + COALESCE((SELECT SUM(total_points) FROM clients WHERE id IN (SELECT value FROM json_each(?))), 0),
           credit_cents = credit_cents + COALESCE((SELECT SUM(credit_cents) FROM clients WHERE id IN (SELECT value FROM json_each(?))), 0)
         WHERE id = ?`,
      )
      .bind(moveIds, moveIds, destId),
    db.prepare(`UPDATE clients SET total_points = 0, credit_cents = 0, tier = ? WHERE id IN (SELECT value FROM json_each(?))`).bind(tierFor(0, tiers), moveIds),
    // Se conservan id, idempotency_key, order_id y vencimientos: solo cambia a qué ficha pertenece cada asiento.
    db.prepare(`UPDATE points_ledger SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, moveIds),
    db.prepare(`UPDATE credit_ledger SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, moveIds),
    // Pedidos de WhatsApp (channel 'whatsapp'); los de Fudo (channel 'fudo') quedan donde están.
    db.prepare(`UPDATE orders SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?)) AND channel = 'whatsapp'`).bind(destId, moveIds),
    db.prepare(`UPDATE reviews SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?)) AND order_id IN (SELECT id FROM orders WHERE client_id = ?)`).bind(destId, moveIds, destId),
    // Un pago pendiente guarda el clientId en su snapshot: el débito, los puntos y las devoluciones tienen que terminar en la cuenta.
    db
      .prepare(`UPDATE payment_intents SET client_id = ?, snapshot = json_set(snapshot, '$.clientId', ?), version = version + 1 WHERE client_id IN (SELECT value FROM json_each(?))`)
      .bind(destId, destId, moveIds),
    db.prepare(`UPDATE reclamos SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, moveIds),
    // Conversaciones de números viejos de la cuenta: sueltas (la cuenta tiene un solo WhatsApp). Las de este número, a la cuenta.
    db.prepare("UPDATE wa_conversations SET client_id = NULL WHERE client_id = ? AND client_phone NOT IN (?, ?)").bind(destId, withNine, withoutNine),
    db.prepare("UPDATE wa_conversations SET client_id = ? WHERE client_phone IN (?, ?)").bind(destId, withNine, withoutNine),
    // La baja manda: si alguna ficha pidió baja (también una sin actividad), la cuenta queda de baja de promociones.
    // Una cuenta atada a Fudo conserva su teléfono, nombre y dirección: solo se completa phone_digits.
    db
      .prepare(
        `UPDATE clients SET phone = CASE WHEN fudo_customer_id IS NULL AND source <> 'fudo' THEN ? ELSE phone END, phone_digits = ?, phone_verified_at = ?,
           unsubscribed_at = COALESCE(unsubscribed_at, (SELECT MIN(unsubscribed_at) FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND unsubscribed_at IS NOT NULL)),
           wa_marketing_opt_in = CASE WHEN unsubscribed_at IS NOT NULL
             OR EXISTS (SELECT 1 FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND unsubscribed_at IS NOT NULL) THEN 0 ELSE wa_marketing_opt_in END,
           tier = CASE WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? ELSE 'Bronce' END
         WHERE id = ?`,
      )
      .bind(`+549${tail}`, tail, at, allIds, allIds, ...tiers, destId),
    db
      .prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, NULL, 'cliente.vinculo_whatsapp', ?)")
      .bind(
        randomUUID(),
        dest.user_id,
        JSON.stringify({
          destino: destId,
          conversacion: conversation.id,
          codigo: codeId,
          origenes: moving.map((s) => ({ id: s.id, puntos: s.total_points, saldo_cents: s.credit_cents })),
          antiguas: stale.map((s) => s.id),
          asientos_puntos: moved.points,
          asientos_saldo: moved.credit,
          pedidos: moved.orders,
          principal,
          mapa: moved.mapa,
          truncado: moved.truncado,
        }),
      ),
  ];

  try {
    await db.batch(statements);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE/i.test(message) && /phone_digits/i.test(message)) return { kind: "phone_taken" };
    const again = await db.prepare("SELECT outcome FROM client_link_codes WHERE id = ?").bind(codeId).first<{ outcome: string | null }>();
    if (again?.outcome === "linked") return { kind: "linked", skippedOld: 0, phone: conversation.client_phone, replayed: true };
    throw error;
  }
  return { kind: "linked", skippedOld: stale.length, phone: conversation.client_phone, accountName: dest.name };
}
