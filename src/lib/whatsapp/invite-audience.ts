import type { createAdminClient } from "@/utils/db/admin";
import { argentineMobile, phoneKey } from "./phone.ts";

type Db = ReturnType<typeof createAdminClient>;

/** Ficha de cliente tal como la lee la invitación: solo lo necesario, nada de direcciones ni pedidos. */
export interface InviteClient {
  id: string;
  name: string;
  phone: string | null;
  /** `clients.phone_digits` si la ficha lo trae; si no se deriva del teléfono. */
  phoneDigits?: string | null;
  /** Tiene cuenta en el portal (user_id). */
  userId: string | null;
  /** Aceptó recibir novedades por WhatsApp (lo marca el local en la ficha, o el propio cliente con ALTA). */
  optedIn: boolean;
  /** Pidió BAJA por WhatsApp o dio de baja su cuenta (`clients.unsubscribed_at`). */
  unsubscribed: boolean;
  isAnonymous: boolean;
}

export interface InviteRecipient {
  clientId: string;
  /** Últimos 10 dígitos del celular: identifica la invitación en todas las campañas. */
  key: string;
}

export type InviteExclusion = "con_cuenta" | "baja" | "sin_permiso" | "telefono" | "ya_invitado" | "duplicado";

export interface InviteAudience {
  recipients: InviteRecipient[];
  /** Cuántos clientes sin cuenta quedan afuera, por motivo. Un cliente cuenta una sola vez (el primer motivo que le toca). */
  excluded: Record<InviteExclusion, number>;
}

/** Ficha de prueba del local («PRUEBA · Nombre»): nunca se invita ni se cuenta. */
const TEST_NAME = /^\s*prueba\s*[·\-–—:|•]/i;

const emptyExcluded = (): Record<InviteExclusion, number> => ({
  con_cuenta: 0, baja: 0, sin_permiso: 0, telefono: 0, ya_invitado: 0, duplicado: 0,
});

/** Todas las claves con las que una ficha puede cruzarse con otra: la guardada y la del celular normalizado. */
function keysOf(client: InviteClient): string[] {
  const keys = [client.phoneDigits || null, phoneKey(client.phone)];
  const mobile = argentineMobile(client.phone);
  if (mobile) keys.push(mobile.slice(-10));
  return [...new Set(keys.filter((k): k is string => Boolean(k)))];
}

/**
 * A quién se invita a crear su cuenta. Función pura: recibe las fichas y los teléfonos ya invitados alguna vez.
 *
 * Entra quien tiene el permiso (aceptó novedades), un celular argentino válido, no pidió BAJA ni dio de baja la cuenta, no es anónimo ni
 * de prueba. Queda afuera quien tiene cuenta o comparte teléfono con alguien que la tiene (registrarse crea OTRA ficha: por eso se cruza
 * por teléfono), los teléfonos ya invitados y los repetidos (un teléfono se invita una sola vez). Si CUALQUIER ficha con ese teléfono
 * pidió BAJA o dio de baja la cuenta, el teléfono queda afuera aunque otra ficha tenga el permiso. No hay forma de saltear el permiso.
 */
export function selectInviteAudience(clients: readonly InviteClient[], invitedKeys: ReadonlySet<string>): InviteAudience {
  const accountKeys = new Set<string>();
  const bajaKeys = new Set<string>();
  for (const client of clients) {
    if (client.userId) keysOf(client).forEach((k) => accountKeys.add(k));
    if (client.unsubscribed) keysOf(client).forEach((k) => bajaKeys.add(k));
  }

  const excluded = emptyExcluded();
  const recipients: InviteRecipient[] = [];
  const taken = new Set<string>();
  const sorted = [...clients].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const client of sorted) {
    if (client.userId || client.isAnonymous || TEST_NAME.test(client.name)) continue;
    const keys = keysOf(client);
    if (client.unsubscribed || keys.some((k) => bajaKeys.has(k))) { excluded.baja += 1; continue; }
    if (keys.some((k) => accountKeys.has(k))) { excluded.con_cuenta += 1; continue; }
    if (!client.optedIn) { excluded.sin_permiso += 1; continue; }
    const mobile = argentineMobile(client.phone);
    if (!mobile) { excluded.telefono += 1; continue; }
    const key = mobile.slice(-10);
    if (invitedKeys.has(key)) { excluded.ya_invitado += 1; continue; }
    if (taken.has(key)) { excluded.duplicado += 1; continue; }
    taken.add(key);
    recipients.push({ clientId: client.id, key });
  }
  return { recipients, excluded };
}

/**
 * Lee TODAS las fichas y TODOS los teléfonos ya invitados (sin paginar: el motor no pone tope y D1 no recibe listas de ids) y arma la
 * audiencia. FALLA CERRADO: si cualquier lectura da error se lanza, nunca se devuelve una lista armada con datos incompletos.
 */
export async function loadInviteAudience(db: Db): Promise<InviteAudience & { names: Map<string, string> }> {
  const [clientsRes, invitesRes] = await Promise.all([
    db.from("clients").select("id, name, phone, phone_digits, user_id, wa_marketing_opt_in, unsubscribed_at, is_anonymous"),
    db.from("wa_invites").select("phone_digits"),
  ]);
  const failed = clientsRes.error ?? invitesRes.error;
  if (failed) throw new Error(`No se pudo armar la lista de la invitación: ${failed.message}`);
  const clients: InviteClient[] = (clientsRes.data ?? []).map((c) => ({
    id: c.id, name: c.name, phone: c.phone, phoneDigits: c.phone_digits ?? null, userId: c.user_id,
    optedIn: c.wa_marketing_opt_in === true, unsubscribed: Boolean(c.unsubscribed_at), isAnonymous: c.is_anonymous === true,
  }));
  const audience = selectInviteAudience(clients, new Set((invitesRes.data ?? []).map((r) => r.phone_digits)));
  return { ...audience, names: new Map(clients.map((c) => [c.id, c.name])) };
}
