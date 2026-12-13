import type { createAdminClient } from "@/utils/db/admin";
import { argentineMobile, phoneKey } from "./phone.ts";

type Db = ReturnType<typeof createAdminClient>;

const SEARCH_LIMIT = 20;
const MIN_QUERY = 3;
/** Código de columna desconocida del motor: la migración 0045 todavía no está aplicada. */
const UNKNOWN_COLUMN = "42703";

export interface ConsentClient {
  id: string;
  name: string;
  phone: string | null;
  hasAccount: boolean;
  optedIn: boolean;
  optInAt: string | null;
  /** Pidió BAJA o dio de baja su cuenta: el local no puede reactivarlo, solo él escribiendo ALTA. */
  unsubscribed: boolean;
  validPhone: boolean;
}

export type ConsentResult =
  | { ok: true; optedIn: boolean }
  | { ok: false; reason: "no_existe" | "baja" | "anonimo" | "error" };

/** Quita los comodines de LIKE: lo que escribe el local se busca tal cual. */
const clean = (q: string): string => q.replace(/[%_\\]/g, " ").trim();

/** Busca fichas por nombre o teléfono para marcar el permiso. Pide al menos 3 caracteres y devuelve hasta 20. */
export async function searchConsentClients(db: Db, query: string): Promise<ConsentClient[]> {
  const q = clean(query);
  if (q.length < MIN_QUERY) return [];
  const digits = q.replace(/\D/g, "");
  const select = "id, name, phone, user_id, wa_marketing_opt_in, wa_opt_in_at, unsubscribed_at, is_anonymous";
  const [byName, byPhone] = await Promise.all([
    db.from("clients").select(select).ilike("name", `%${q}%`).eq("is_anonymous", false).order("name").limit(SEARCH_LIMIT),
    digits.length >= MIN_QUERY
      ? db.from("clients").select(select).like("phone_digits", `%${digits}%`).eq("is_anonymous", false).order("name").limit(SEARCH_LIMIT)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const failed = byName.error ?? byPhone.error;
  if (failed) throw new Error("No se pudo buscar a los clientes.");
  const seen = new Set<string>();
  return [...(byName.data ?? []), ...(byPhone.data ?? [])]
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
    .slice(0, SEARCH_LIMIT)
    .map((c) => ({
      id: c.id, name: c.name, phone: c.phone, hasAccount: Boolean(c.user_id), optedIn: c.wa_marketing_opt_in === true,
      optInAt: (c as { wa_opt_in_at?: string | null }).wa_opt_in_at ?? null, unsubscribed: Boolean(c.unsubscribed_at), validPhone: argentineMobile(c.phone) !== null,
    }));
}

/**
 * Marca o saca el permiso de novedades por WhatsApp (lo pide el cliente, el local lo anota). Guarda fecha y quién lo marcó (id del usuario
 * admin; nunca nombre ni teléfono). NO puede reactivar a quien pidió BAJA o dio de baja su cuenta, ni a una ficha con el mismo teléfono que
 * lo haya hecho: esos solo vuelven si ellos escriben ALTA por WhatsApp. La condición va en el mismo UPDATE, así no hay carrera con una BAJA.
 * Si la migración 0045 todavía no está aplicada, guarda solo el permiso (sin fecha ni autor).
 */
export async function setConsent(db: Db, clientId: string, optIn: boolean, adminId: string, now: Date = new Date()): Promise<ConsentResult> {
  const found = await db.from("clients").select("id, phone, is_anonymous, unsubscribed_at").eq("id", clientId).maybeSingle();
  if (found.error) return { ok: false, reason: "error" };
  if (!found.data) return { ok: false, reason: "no_existe" };
  if (optIn) {
    if (found.data.is_anonymous === true) return { ok: false, reason: "anonimo" };
    if (found.data.unsubscribed_at) return { ok: false, reason: "baja" };
    const key = phoneKey(found.data.phone);
    if (key) {
      const same = await db.from("clients").select("id, unsubscribed_at").eq("phone_digits", key);
      if (same.error) return { ok: false, reason: "error" };
      if ((same.data ?? []).some((c) => c.unsubscribed_at)) return { ok: false, reason: "baja" };
    }
  }

  const full = optIn
    ? { wa_marketing_opt_in: true, wa_opt_in_at: now.toISOString(), wa_opt_in_by: adminId }
    : { wa_marketing_opt_in: false, wa_opt_in_at: null, wa_opt_in_by: null };
  const write = (patch: typeof full | { wa_marketing_opt_in: boolean }) => {
    const query = db.from("clients").update(patch).eq("id", clientId);
    return (optIn ? query.is("unsubscribed_at", null) : query).select("id");
  };
  let res = await write(full);
  if (res.error?.code === UNKNOWN_COLUMN) res = await write({ wa_marketing_opt_in: optIn });
  if (res.error) return { ok: false, reason: "error" };
  if ((res.data ?? []).length === 0) return { ok: false, reason: optIn ? "baja" : "no_existe" };
  return { ok: true, optedIn: optIn };
}
