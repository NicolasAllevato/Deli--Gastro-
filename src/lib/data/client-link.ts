/**
 * Cuenta única: vincula el WhatsApp con la cuenta del portal con una prueba (el código sale de la sesión de la cuenta y llega por el chat
 * desde ese número) y une las fichas de ese teléfono en la cuenta. docs: migración 0046.
 *
 * Flujo: createLinkCode (portal) → el cliente manda «Vincular mi cuenta: CÓDIGO» → askLink (el bot pregunta «¿es tu cuenta?») →
 * answerLink SÍ → mergeIntoAccount. El teléfono sale SIEMPRE de wa_conversations (nunca de un cuerpo que mande alguien).
 *
 * REGLA DEL PROYECTO: las fichas de Fudo (source = 'fudo' o con fudo_customer_id) no se borran, no se unen ni cambian nombre, teléfono,
 * dirección o fudo_customer_id; sus pedidos de Fudo quedan donde están. De ellas solo salen puntos, saldo y lo de WhatsApp.
 * Las fichas de origen tampoco se borran ni se editan: quedan sin puntos ni saldo y NO vuelven a matchear por teléfono porque quien busca
 * por teléfono prefiere la cuenta con phone_verified_at (ver clientByPhone del Worker y findClientId). Es el mecanismo menos invasivo:
 * no toca el teléfono de ninguna ficha.
 */
import { randomUUID } from "node:crypto";
import {
  LINK_ANSWER_WINDOW_MS, LINK_CODE_TTL_MS, generateLinkCode, hashLinkCode, maskAccountEmail, shortName,
} from "../clients/link-code.ts";
import { ForbiddenError, type Actor } from "./actor.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

const CODES_PER_HOUR = 5;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 60 * 60_000;
const MAX_SOURCES = 40; // igual que el LIMIT de la consulta de fichas de origen

export const LINK_REPLIES = {
  invalid: "No pude usar ese código. Generá uno nuevo desde tu perfil en el portal y mandalo de nuevo.",
  locked: "Hubo demasiados intentos con códigos que no sirven. Probá de nuevo más tarde.",
  phoneTaken: "Este WhatsApp ya está vinculado a otra cuenta. Si es tuyo, escribinos y lo resolvemos.",
  rejected: "Listo, no unimos nada. Si no reconocés esa cuenta, ignorá el código.",
  linked: "Listo, ya unimos este WhatsApp con tu cuenta. Tus puntos y tu saldo quedan en un solo lugar.",
  expired: "La vinculación venció. Generá un código nuevo desde tu perfil en el portal.",
  unavailable: "No pude vincular tu cuenta en este momento. Probá de nuevo en un rato.",
} as const;

const askText = (name: string, email: string) =>
  `Vas a unir este WhatsApp con la cuenta de ${shortName(name)} (${maskAccountEmail(email)}). Si es tuya, respondé SÍ. Si no la reconocés, respondé NO.`;

/** La migración 0046 todavía no está aplicada: columna o tabla inexistente (el código nuevo no puede romper lo que ya anda). */
export function isMissingLinkSchema(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /no such (column|table)|columna desconocida|42703|unknown column/i.test(message);
}

const tailOf = (phone: string): string => phone.replace(/\D/g, "").slice(-10);
const iso = (d: Date): string => d.toISOString();

// --- Alta del código y estado (portal) ---

export type CreateCodeResult =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; reason: "rate" | "no_client" | "unavailable" };

export interface LinkOptions {
  /** Secreto del servidor con el que se firma el hash del código. */
  secret: string;
  now?: () => Date;
  random?: (n: number) => Uint8Array;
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
    const recent = await db
      .prepare("SELECT COUNT(*) AS n FROM client_link_codes WHERE client_id = ? AND created_at > ?")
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
  clientNumber: number | null;
  linked: boolean;
  /** Teléfono verificado (solo la terminación), null si no está vinculado. */
  phone: string | null;
}

/** Estado de la cuenta de la sesión. Sin la migración 0046: sin número y sin vincular. */
export async function linkStatus(db: SqlDatabase, actor: Actor): Promise<LinkStatus> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  try {
    const row = await db
      .prepare("SELECT client_number, phone, phone_verified_at FROM clients WHERE user_id = ? AND is_anonymous = 0")
      .bind(actor.userId)
      .first<{ client_number: number | null; phone: string | null; phone_verified_at: string | null }>();
    return { clientNumber: row?.client_number ?? null, linked: Boolean(row?.phone_verified_at), phone: row?.phone_verified_at ? row.phone : null };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { clientNumber: null, linked: false, phone: null };
    throw error;
  }
}

// --- Bot: pregunta y respuesta ---

export type AskResult =
  | { kind: "asked"; reply: string }
  | { kind: "invalid" | "locked" | "phone_taken" | "unavailable"; reply: string };

interface ConversationRow { id: string; client_phone: string }
interface CodeRow { id: string; client_id: string; expires_at: string; conversation_id: string | null; used_at: string | null; asked_at: string | null; outcome: string | null }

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

/**
 * Paso a): el cliente mandó un código desde esta conversación. Se valida (hash, vigencia, uso, un solo chat por código), se guarda a qué
 * conversación se le preguntó y se devuelve la pregunta. Repetir el mismo mensaje devuelve la misma pregunta (reintentos de la cola).
 * Un código inválido o ajeno responde siempre lo mismo.
 */
export async function askLink(db: SqlDatabase, input: { conversationId: string; code: string }, opts: LinkOptions): Promise<AskResult> {
  const now = (opts.now ?? (() => new Date()))();
  try {
    const conversation = await conversationOf(db, input.conversationId);
    if (!conversation || tailOf(conversation.client_phone).length !== 10) return { kind: "invalid", reply: LINK_REPLIES.invalid };
    if (await isLocked(db, conversation.id, now)) return { kind: "locked", reply: LINK_REPLIES.locked };

    const row = await db
      .prepare("SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, outcome FROM client_link_codes WHERE code_hash = ?")
      .bind(await hashLinkCode(input.code, opts.secret))
      .first<CodeRow>();
    if (!row || row.used_at || row.expires_at <= iso(now) || (row.conversation_id && row.conversation_id !== conversation.id)) {
      return invalid(db, conversation.id, now);
    }
    const account = await db
      .prepare(`SELECT c.name AS name, u.email AS email FROM clients c JOIN "user" u ON u.id = c.user_id WHERE c.id = ? AND c.is_anonymous = 0`)
      .bind(row.client_id)
      .first<{ name: string; email: string }>();
    if (!account) return invalid(db, conversation.id, now);

    const taken = await db
      .prepare("SELECT id FROM clients WHERE phone_digits = ? AND phone_verified_at IS NOT NULL AND id <> ? LIMIT 1")
      .bind(tailOf(conversation.client_phone), row.client_id)
      .first();
    if (taken) return { kind: "phone_taken", reply: LINK_REPLIES.phoneTaken };

    const claimed = await db
      .prepare("UPDATE client_link_codes SET conversation_id = ?, asked_at = ? WHERE id = ? AND used_at IS NULL AND (conversation_id IS NULL OR conversation_id = ?)")
      .bind(conversation.id, iso(now), row.id, conversation.id)
      .run();
    if (claimed.meta.changes !== 1) return invalid(db, conversation.id, now);
    return { kind: "asked", reply: askText(account.name, account.email) };
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
    throw error;
  }
}

export type AnswerResult =
  | { kind: "none" }
  | { kind: "linked" | "rejected" | "expired" | "phone_taken" | "unavailable"; reply: string; replayed?: boolean };

interface AskedRow extends CodeRow { client_id: string }

/** Cuántos mensajes salientes hubo en la conversación después de la pregunta: solo vale la respuesta si la pregunta fue lo último que se dijo. */
async function outboundAfter(db: SqlDatabase, conversationId: string, askedAt: string): Promise<number> {
  const r = await db
    .prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE conversation_id = ? AND direction = 'out' AND created_at > ?")
    .bind(conversationId, askedAt)
    .first<{ n: number }>();
  return Number(r?.n ?? 0);
}

/**
 * ¿La conversación tiene una vinculación preguntada hace menos de 10 minutos, sin resolver y cuya pregunta es lo último que dijo el bot?
 * Es la regla que separa este SÍ del SÍ que confirma un pedido: si el bot dijo otra cosa después (una cotización, p. ej.), la pregunta
 * de vinculación ya no es la última y el SÍ va al pedido.
 */
export async function pendingLinkQuestion(db: SqlDatabase, conversationId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT asked_at, expires_at FROM client_link_codes WHERE conversation_id = ? AND asked_at IS NOT NULL AND used_at IS NULL
         ORDER BY asked_at DESC LIMIT 1`,
      )
      .bind(conversationId)
      .first<{ asked_at: string; expires_at: string }>();
    if (!row) return false;
    if (row.expires_at <= iso(now) || row.asked_at <= iso(new Date(now.getTime() - LINK_ANSWER_WINDOW_MS))) return false;
    return (await outboundAfter(db, conversationId, row.asked_at)) <= 1;
  } catch {
    return false;
  }
}

/** Paso b): SÍ une las fichas; NO no une nada. Atómico e idempotente ante reintentos. */
export async function answerLink(db: SqlDatabase, input: { conversationId: string; answer: "yes" | "no" }, opts: LinkOptions): Promise<AnswerResult> {
  const now = (opts.now ?? (() => new Date()))();
  try {
    const conversation = await conversationOf(db, input.conversationId);
    if (!conversation) return { kind: "none" };
    const row = await db
      .prepare(
        `SELECT id, client_id, expires_at, conversation_id, used_at, asked_at, outcome FROM client_link_codes
         WHERE conversation_id = ? AND asked_at IS NOT NULL ORDER BY asked_at DESC LIMIT 1`,
      )
      .bind(conversation.id)
      .first<AskedRow>();
    if (!row?.asked_at) return { kind: "none" };
    const fresh = row.asked_at > iso(new Date(now.getTime() - LINK_ANSWER_WINDOW_MS));
    if (row.used_at) {
      if (!fresh || !row.outcome) return { kind: "none" };
      return { kind: row.outcome === "linked" ? "linked" : "rejected", reply: row.outcome === "linked" ? LINK_REPLIES.linked : LINK_REPLIES.rejected, replayed: true };
    }
    if (!fresh || row.expires_at <= iso(now)) return { kind: "expired", reply: LINK_REPLIES.expired };
    if ((await outboundAfter(db, conversation.id, row.asked_at)) > 1) return { kind: "none" };

    if (input.answer === "no") {
      await db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'rejected' WHERE id = ? AND used_at IS NULL").bind(iso(now), row.id).run();
      return { kind: "rejected", reply: LINK_REPLIES.rejected };
    }
    return await mergeIntoAccount(db, { codeId: row.id, destId: row.client_id, conversation }, now);
  } catch (error: unknown) {
    if (isMissingLinkSchema(error)) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
    throw error;
  }
}

// --- Unión de fichas ---

interface SourceRow { id: string; source: string; fudo_customer_id: number | null; unsubscribed_at: string | null }

const TIER_NAMES = ["Bronce", "Plata", "Oro", "Platino"] as const;

/** Umbrales de nivel (global_config.niveles_lealtad o los de siempre) como 4 pares fijos (desde, nombre) de mayor a menor. */
async function tierParams(db: SqlDatabase): Promise<Array<string | number>> {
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

const GUARD = (cond: string) => `SELECT json(CASE WHEN ${cond} THEN '1' ELSE 'x' END)`;

/**
 * Une las fichas sin cuenta de ESE teléfono en la ficha de la cuenta, en un solo db.batch con guardas (si una falla, nada queda a medias).
 * Destino = ficha de la cuenta. Origen = fichas con user_id NULL, no anónimas, con ese phone_digits o a las que apunta una conversación de
 * ese teléfono. Una ficha que ya tiene OTRA cuenta (vínculo viejo) no se toca: solo la conversación se apunta a la cuenta verificada.
 */
async function mergeIntoAccount(
  db: SqlDatabase, input: { codeId: string; destId: string; conversation: ConversationRow }, now: Date,
): Promise<AnswerResult> {
  const { codeId, destId, conversation } = input;
  const tail = tailOf(conversation.client_phone);
  const dest = await db
    .prepare("SELECT id, user_id, source, fudo_customer_id, phone_digits FROM clients WHERE id = ? AND is_anonymous = 0")
    .bind(destId)
    .first<{ id: string; user_id: string | null; source: string; fudo_customer_id: number | null; phone_digits: string | null }>();
  if (!dest?.user_id) return { kind: "expired", reply: LINK_REPLIES.expired };
  const unsupported = dest.source === "fudo" || dest.fudo_customer_id !== null;
  if (unsupported) return { kind: "unavailable", reply: LINK_REPLIES.unavailable };
  const taken = await db.prepare("SELECT id FROM clients WHERE phone_digits = ? AND phone_verified_at IS NOT NULL AND id <> ? LIMIT 1").bind(tail, destId).first();
  if (taken) return { kind: "phone_taken", reply: LINK_REPLIES.phoneTaken };

  const { results } = await db
    .prepare(
      `SELECT id, source, fudo_customer_id, unsubscribed_at FROM clients
       WHERE id <> ? AND is_anonymous = 0 AND user_id IS NULL
         AND (phone_digits = ? OR id IN (SELECT client_id FROM wa_conversations WHERE client_id IS NOT NULL AND substr(client_phone, -10) = ?))
       LIMIT 40`,
    )
    .bind(destId, tail, tail)
    .all<SourceRow>();
  const sources = results.slice(0, MAX_SOURCES);
  const ids = JSON.stringify(sources.map((s) => s.id));
  const tiers = await tierParams(db);
  const at = iso(now);

  const statements: SqlStatement[] = [
    db.prepare(GUARD("EXISTS (SELECT 1 FROM client_link_codes WHERE id = ? AND used_at IS NULL)")).bind(codeId),
    db.prepare(GUARD("EXISTS (SELECT 1 FROM clients WHERE id = ? AND user_id IS NOT NULL)")).bind(destId),
    db.prepare(GUARD(`NOT EXISTS (SELECT 1 FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND user_id IS NOT NULL)`)).bind(ids),
    db.prepare("UPDATE client_link_codes SET used_at = ?, outcome = 'linked' WHERE id = ? AND used_at IS NULL").bind(at, codeId),
    // Los triggers de saldo solo corren en INSERT: al mover filas por UPDATE los totales se trasladan a mano.
    db
      .prepare(
        `UPDATE clients SET
           total_points = total_points + COALESCE((SELECT SUM(total_points) FROM clients WHERE id IN (SELECT value FROM json_each(?))), 0),
           credit_cents = credit_cents + COALESCE((SELECT SUM(credit_cents) FROM clients WHERE id IN (SELECT value FROM json_each(?))), 0)
         WHERE id = ?`,
      )
      .bind(ids, ids, destId),
    db.prepare(`UPDATE clients SET total_points = 0, credit_cents = 0 WHERE id IN (SELECT value FROM json_each(?))`).bind(ids),
    // Se conservan id, idempotency_key, order_id y vencimientos: solo cambia a qué ficha pertenece cada asiento.
    db.prepare(`UPDATE points_ledger SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, ids),
    db.prepare(`UPDATE credit_ledger SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, ids),
    // Pedidos de WhatsApp (channel 'whatsapp'); los de Fudo (channel 'fudo') quedan donde están.
    db.prepare(`UPDATE orders SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?)) AND channel = 'whatsapp'`).bind(destId, ids),
    db.prepare(`UPDATE reviews SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?)) AND order_id IN (SELECT id FROM orders WHERE client_id = ?)`).bind(destId, ids, destId),
    // Un pago pendiente guarda el clientId en su snapshot: el débito, los puntos y las devoluciones tienen que terminar en la cuenta.
    db
      .prepare(`UPDATE payment_intents SET client_id = ?, snapshot = json_set(snapshot, '$.clientId', ?), version = version + 1 WHERE client_id IN (SELECT value FROM json_each(?))`)
      .bind(destId, destId, ids),
    db.prepare(`UPDATE reclamos SET client_id = ? WHERE client_id IN (SELECT value FROM json_each(?))`).bind(destId, ids),
    db.prepare("UPDATE wa_conversations SET client_id = ? WHERE substr(client_phone, -10) = ?").bind(destId, tail),
    // La baja manda: si alguna ficha pidió baja, la cuenta queda de baja de promociones.
    db
      .prepare(
        `UPDATE clients SET phone = ?, phone_digits = ?, phone_verified_at = ?,
           unsubscribed_at = COALESCE(unsubscribed_at, (SELECT MIN(unsubscribed_at) FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND unsubscribed_at IS NOT NULL)),
           wa_marketing_opt_in = CASE WHEN unsubscribed_at IS NOT NULL
             OR EXISTS (SELECT 1 FROM clients WHERE id IN (SELECT value FROM json_each(?)) AND unsubscribed_at IS NOT NULL) THEN 0 ELSE wa_marketing_opt_in END,
           tier = CASE WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? ELSE 'Bronce' END
         WHERE id = ?`,
      )
      .bind(`+549${tail}`, tail, at, ids, ids, ...tiers, destId),
    db
      .prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, NULL, 'cliente.vinculo_whatsapp', ?)")
      .bind(randomUUID(), dest.user_id, JSON.stringify({ destino: destId, origenes: sources.map((s) => s.id), conversacion: conversation.id, codigo: codeId })),
  ];

  try {
    await db.batch(statements);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE/i.test(message) && /phone_digits/i.test(message)) return { kind: "phone_taken", reply: LINK_REPLIES.phoneTaken };
    const again = await db.prepare("SELECT outcome FROM client_link_codes WHERE id = ?").bind(codeId).first<{ outcome: string | null }>();
    if (again?.outcome === "linked") return { kind: "linked", reply: LINK_REPLIES.linked, replayed: true };
    throw error;
  }
  return { kind: "linked", reply: LINK_REPLIES.linked };
}
