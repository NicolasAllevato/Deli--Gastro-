import type { createAdminClient } from "@/utils/db/admin";
import { phoneKey } from "./phone.ts";

type Db = ReturnType<typeof createAdminClient>;

/** Código de columna desconocida del motor: la migración 0045 todavía no está aplicada. */
const UNKNOWN_COLUMN = "42703";

export type ConsentResult =
  | { ok: true; optedIn: boolean }
  | { ok: false; reason: "no_existe" | "baja" | "anonimo" | "error" };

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
