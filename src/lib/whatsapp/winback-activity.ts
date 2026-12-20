import type { createAdminClient } from "@/utils/db/admin";

type Db = ReturnType<typeof createAdminClient>;

/** Días sin actividad tras los cuales se le escribe a quien ya compró una vez. */
export const WINBACK_DAYS = 180;
const DAY_MS = 86_400_000;
/** D1 acepta como máximo 100 parámetros por consulta. */
const MAX_IN = 90;

export function chunksOf<T>(items: readonly T[], size: number = MAX_IN): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) throw new Error(`No se pudo leer ${what}: ${res.error?.message ?? "sin datos"}`);
  return res.data;
}

/**
 * Clientes con actividad en los últimos `days` días: un pedido no cancelado, una acreditación de puntos (cubre las compras de Fudo, que caen
 * en otra ficha) o un mensaje entrante de su conversación. Falla cerrado: si una lectura falla se lanza y nadie queda como «inactivo».
 */
export async function activeClientIds(db: Db, clientIds: readonly string[], now: Date, days: number = WINBACK_DAYS): Promise<Set<string>> {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const active = new Set<string>();
  for (const part of chunksOf(clientIds)) {
    const [orders, ledger, conversations] = await Promise.all([
      db.from("orders").select("client_id").in("client_id", part).neq("status", "Cancelado").gt("created_at", cutoff),
      db.from("points_ledger").select("client_id").in("client_id", part).gt("delta", 0).gt("created_at", cutoff),
      db.from("wa_conversations").select("id, client_id").in("client_id", part),
    ]);
    for (const o of must(orders, "los pedidos recientes")) if (o.client_id) active.add(o.client_id);
    for (const l of must(ledger, "los puntos recientes")) active.add(l.client_id);
    const owner = new Map(must(conversations, "las conversaciones").map((c) => [c.id, c.client_id as string]));
    for (const ids of chunksOf([...owner.keys()])) {
      const inbound = must(await db.from("wa_messages").select("conversation_id").in("conversation_id", ids).eq("direction", "in").gt("created_at", cutoff), "los mensajes recientes");
      for (const m of inbound) {
        const client = owner.get(m.conversation_id);
        if (client) active.add(client);
      }
    }
  }
  return active;
}
