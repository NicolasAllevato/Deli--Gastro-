import { createHmac, randomInt } from "node:crypto";
import { z } from "zod";
import { cleanEnv } from "@/lib/clean-env";
import { demoModeFor } from "@/lib/demo/mode";
import type { createAdminClient } from "@/utils/db/admin";
import { decryptPin, encryptPin, pinKeyB64 } from "@/lib/courier-pin-crypto";
import type { OrderStatus } from "@/types/database";
import { shiftDay } from "@/lib/courier-shift-day";

type Db = ReturnType<typeof createAdminClient>;

/**
 * Repartidores con ingreso por PIN de 6 dígitos.
 * El PIN identifica al repartidor, así que es único. Se guarda solo su HMAC con una clave del
 * servidor: sin la clave, la tabla no alcanza para probar todos los PIN posibles.
 */
export const PIN_LENGTH = 6;
/** Largo de los PIN viejos: ya no entran; solo sirve para marcarlos en el panel y resetearlos. */
const RETIRED_PIN_LENGTH = 4;
/** Alta, reseteo e ingreso: siempre 6 números. */
export const pinSchema = z.string().regex(/^\d{6}$/, "El PIN tiene que tener 6 números.");
export const courierNameSchema = z.string().trim().min(2, "Poné el nombre del repartidor.").max(60);

export interface Courier {
  userId: string;
  name: string;
  active: boolean;
  /** Dígitos del PIN actual si hay copia cifrada (4 = viejo, hay que resetearlo); null si no se sabe. */
  pinDigits?: 4 | 6 | null;
  createdAt: string;
  updatedAt: string;
}

/** Lo que hace falta del sistema de usuarios (Better Auth): se inyecta para poder probarlo sin la nube. */
export interface CourierAuth {
  /** Crea el usuario con rol repartidor; devuelve su id. */
  createUser(name: string): Promise<{ id: string } | { error: string }>;
  /** Bloquea o habilita el usuario (al desactivar, se cortan también las sesiones abiertas). */
  setBlocked(userId: string, blocked: boolean): Promise<string | null>;
  /** Cambia el nombre del usuario (la sesión del repartidor se identifica por él); devuelve un mensaje si falla. */
  rename(userId: string, name: string): Promise<string | null>;
}

export type CourierResult = { ok: true; courier: Courier; pin: string } | { ok: false; status: number; error: string };

/** Clave fija del modo demo. El repartidor de ejemplo entra con DEMO_COURIER_PIN. */
export const DEMO_PIN_SECRET = "demo-courier-pin";
export const DEMO_COURIER_PIN = "123456";

const PIN_TAKEN = "Ese PIN ya lo usa otro repartidor. Elegí otro o generá uno.";
const NAME_TAKEN = "Ya hay un repartidor con ese nombre (sin importar mayúsculas, tildes ni espacios). Elegí otro para que no se confundan sus pedidos.";

/** Forma comparable de un nombre: sin mayúsculas, tildes ni espacios. */
export function courierNameKey(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, "");
}

/** ¿Otro repartidor (activo o no) ya usa ese nombre? */
async function nameTaken(db: Db, name: string, exceptUserId?: string): Promise<boolean> {
  const { data, error } = await db.from("couriers").select("user_id, name");
  if (error) throw new Error(`No se pudo verificar el nombre: ${error.message}`);
  const key = courierNameKey(name);
  return ((data ?? []) as { user_id: string; name: string }[]).some((r) => r.user_id !== exceptUserId && courierNameKey(r.name) === key);
}

/** Clave del HMAC de los PIN: COURIER_PIN_SECRET (solo existe en el servidor). */
export function pinSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = cleanEnv(env.COURIER_PIN_SECRET);
  if (secret) return secret;
  if (demoModeFor(env)) return DEMO_PIN_SECRET;
  throw new Error("Falta COURIER_PIN_SECRET para los PIN de repartidores.");
}

/**
 * Clave anterior con la que pueden estar los hashes guardados. Si se define COURIER_PIN_LEGACY_KEY
 * (opcional; era la service role de Supabase con que se firmaban los PIN antes de tener
 * COURIER_PIN_SECRET), los PIN hechos con ella siguen entrando y se re-hashean con la clave
 * actual en el próximo ingreso. Sin la variable no hay verificación legacy.
 */
export function legacyPinSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const current = pinSecret(env);
  const legacy = cleanEnv(env.COURIER_PIN_LEGACY_KEY);
  return legacy && legacy !== current ? [legacy] : [];
}

export function hashPin(pin: string, secret: string = pinSecret()): string {
  return createHmac("sha256", secret).update(`courier-pin:${pin}`).digest("hex");
}

export function generatePin(): string {
  return String(randomInt(0, 10 ** PIN_LENGTH)).padStart(PIN_LENGTH, "0");
}

type CourierRow = { user_id: string; name: string; active: boolean; created_at: string; updated_at: string };

const toCourier = (r: CourierRow): Courier => ({
  userId: r.user_id,
  name: r.name,
  active: r.active,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const COLUMNS = "user_id, name, active, created_at, updated_at";

/**
 * Lista para el admin. `pinDigits` sale de descifrar la copia del PIN (nunca se devuelve el PIN):
 * así el panel marca los de 4 dígitos para resetear.
 */
export async function listCouriers(db: Db): Promise<Courier[]> {
  const { data, error } = await db.from("couriers").select(`${COLUMNS}, pin_encrypted`).order("name", { ascending: true });
  if (error) throw new Error(`No se pudieron leer los repartidores: ${error.message}`);
  const key = pinKeyB64();
  return Promise.all(
    ((data ?? []) as Array<CourierRow & { pin_encrypted: string | null }>).map(async (r) => {
      const pin = key && r.pin_encrypted ? await decryptPin(r.pin_encrypted, r.user_id, key) : null;
      const digits = pin?.length === PIN_LENGTH ? 6 : pin?.length === RETIRED_PIN_LENGTH ? 4 : null;
      return { ...toCourier(r), pinDigits: digits };
    }),
  );
}

/** Todos los hashes con que puede estar guardado un PIN: el de la clave actual y los de claves anteriores. */
function pinHashes(pin: string): string[] {
  return [hashPin(pin), ...legacyPinSecrets().map((secret) => hashPin(pin, secret))];
}

/** ¿Algún otro repartidor usa ese PIN? Mira también los hashes viejos, que todavía no se migraron. */
async function pinTaken(db: Db, pin: string, exceptUserId?: string): Promise<boolean> {
  const { data, error } = await db.from("couriers").select("user_id").in("pin_hash", pinHashes(pin));
  if (error) throw new Error(`No se pudo verificar el PIN: ${error.message}`);
  return ((data ?? []) as { user_id: string }[]).some((r) => r.user_id !== exceptUserId);
}

/** PIN pedido por el admin, o uno al azar que no esté en uso. */
async function choosePin(db: Db, requested: string | undefined, exceptUserId?: string): Promise<string | null> {
  if (requested) return (await pinTaken(db, requested, exceptUserId)) ? null : requested;
  for (let i = 0; i < 50; i++) {
    const pin = generatePin();
    if (!(await pinTaken(db, pin, exceptUserId))) return pin;
  }
  return null;
}

/** Copia cifrada del PIN, o null si no hay COURIER_PIN_KEY (el PIN sigue funcionando, pero no se puede volver a ver). */
async function sealPin(pin: string, userId: string): Promise<string | null> {
  const key = pinKeyB64();
  return key ? encryptPin(pin, userId, key) : null;
}

const isUniqueViolation = (error: { code?: string } | null): boolean => error?.code === "23505";

export async function createCourier(
  db: Db,
  auth: CourierAuth,
  input: { name: string; pin?: string },
): Promise<CourierResult> {
  if (await nameTaken(db, input.name)) return { ok: false, status: 409, error: NAME_TAKEN };
  const pin = await choosePin(db, input.pin);
  if (!pin) return { ok: false, status: 409, error: PIN_TAKEN };

  const created = await auth.createUser(input.name);
  if ("error" in created) return { ok: false, status: 502, error: created.error };

  const { data, error } = await db
    .from("couriers")
    .insert({
      user_id: created.id,
      name: input.name,
      pin_hash: hashPin(pin),
      pin_encrypted: await sealPin(pin, created.id),
    })
    .select(COLUMNS)
    .single();
  if (error || !data) {
    return isUniqueViolation(error)
      ? { ok: false, status: 409, error: PIN_TAKEN }
      : { ok: false, status: 500, error: "No se pudo guardar el repartidor." };
  }
  return { ok: true, courier: toCourier(data as CourierRow), pin };
}

export async function changeCourierPin(db: Db, userId: string, requested?: string): Promise<CourierResult> {
  const pin = await choosePin(db, requested, userId);
  if (!pin) return { ok: false, status: 409, error: PIN_TAKEN };

  const { data, error } = await db
    .from("couriers")
    .update({
      pin_hash: hashPin(pin),
      pin_encrypted: await sealPin(pin, userId),
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .select(COLUMNS)
    .maybeSingle();
  if (isUniqueViolation(error)) return { ok: false, status: 409, error: PIN_TAKEN };
  if (error) return { ok: false, status: 500, error: "No se pudo cambiar el PIN." };
  if (!data) return { ok: false, status: 404, error: "Repartidor no encontrado." };
  return { ok: true, courier: toCourier(data as CourierRow), pin };
}

export async function setCourierActive(
  db: Db,
  auth: CourierAuth,
  userId: string,
  active: boolean,
): Promise<{ ok: true; courier: Courier } | { ok: false; status: number; error: string }> {
  const { data, error } = await db
    .from("couriers")
    .update({ active, updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, status: 500, error: "No se pudo actualizar el repartidor." };
  if (!data) return { ok: false, status: 404, error: "Repartidor no encontrado." };

  const blockError = await auth.setBlocked(userId, !active);
  if (blockError) return { ok: false, status: 502, error: blockError };
  return { ok: true, courier: toCourier(data as CourierRow) };
}

/**
 * Repartidor activo con ese PIN, o null. Si el PIN estaba guardado con una clave anterior,
 * se re-hashea con la actual (solo si nadie lo cambió en el medio).
 */
export async function findCourierByPin(db: Db, pin: string): Promise<Courier | null> {
  if (!pinSchema.safeParse(pin).success) return null;
  const current = hashPin(pin);
  for (const candidate of pinHashes(pin)) {
    const { data, error } = await db
      .from("couriers")
      .select(COLUMNS)
      .eq("pin_hash", candidate)
      .eq("active", true)
      .maybeSingle();
    if (error) throw new Error(`No se pudo verificar el PIN: ${error.message}`);
    if (!data) continue;
    const courier = toCourier(data as CourierRow);
    if (candidate !== current) {
      const upgrade = await db
        .from("couriers")
        .update({ pin_hash: current })
        .eq("user_id", courier.userId)
        .eq("pin_hash", candidate);
      // Si falla, el ingreso sigue: se reintenta en el próximo.
      if (upgrade.error) console.error("[couriers] migrando el hash del PIN", upgrade.error.message);
    }
    return courier;
  }
  return null;
}

/** Estados de un pedido que todavía puede estar en manos de un repartidor. */
const IN_FLIGHT_STATUSES: OrderStatus[] = ["Recibidos", "En Preparación", "En Camino"];

type RenameResult = { ok: true; courier: Courier } | { ok: false; status: number; error: string };

/**
 * Renombra al repartidor. La identidad de sus pedidos y de su habilitación del día es el nombre, así que cambia
 * a la vez en el usuario, en la ficha, en los pedidos en curso y en el turno de hoy. Si un paso falla, deshace los anteriores.
 */
export async function renameCourier(db: Db, auth: CourierAuth, userId: string, name: string): Promise<RenameResult> {
  const { data: current, error: readError } = await db.from("couriers").select("name").eq("user_id", userId).maybeSingle();
  if (readError) return { ok: false, status: 500, error: "No se pudo actualizar el repartidor." };
  if (!current) return { ok: false, status: 404, error: "Repartidor no encontrado." };
  const oldName = (current as { name: string }).name;
  if (await nameTaken(db, name, userId)) return { ok: false, status: 409, error: NAME_TAKEN };

  const undo: Array<() => Promise<unknown>> = [];
  const fail = async (): Promise<RenameResult> => {
    for (const step of undo.reverse()) await Promise.resolve(step()).catch(() => undefined);
    return { ok: false, status: 500, error: "No se pudo actualizar el repartidor." };
  };
  const moveOrders = async (from: string, to: string) =>
    (await db.from("orders").update({ courier_name: to }).eq("courier_name", from).in("status", IN_FLIGHT_STATUSES)).error;
  const moveShifts = async (from: string, to: string) =>
    (await db.from("courier_shifts").update({ courier_name: to }).eq("courier_name", from).eq("shift_day", shiftDay())).error;

  if (oldName !== name) {
    if (await moveOrders(oldName, name)) return fail();
    undo.push(() => moveOrders(name, oldName));
    // La demo no guarda habilitaciones.
    if (!demoModeFor(process.env)) {
      if (await moveShifts(oldName, name)) return fail();
      undo.push(() => moveShifts(name, oldName));
    }
  }
  const renamedUser = await auth.rename(userId, name);
  if (renamedUser) {
    await fail();
    return { ok: false, status: 502, error: renamedUser };
  }
  undo.push(() => auth.rename(userId, oldName));

  const { data, error } = await db
    .from("couriers")
    .update({ name, updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .select(COLUMNS)
    .maybeSingle();
  if (error || !data) return fail();
  return { ok: true, courier: toCourier(data as CourierRow) };
}

export const PIN_UNAVAILABLE = "No disponible — reseteá la clave para verla.";

/** PIN actual descifrado, solo para el admin. pin: null si no hay copia cifrada o no se puede descifrar. */
export async function revealCourierPin(
  db: Db,
  userId: string,
): Promise<{ ok: true; pin: string | null } | { ok: false; status: number; error: string }> {
  const { data, error } = await db.from("couriers").select("user_id, pin_encrypted").eq("user_id", userId).maybeSingle();
  if (error) return { ok: false, status: 500, error: "No se pudo leer el PIN." };
  if (!data) return { ok: false, status: 404, error: "Repartidor no encontrado." };
  const blob = (data as { pin_encrypted: string | null }).pin_encrypted;
  const key = pinKeyB64();
  if (!blob || !key) return { ok: true, pin: null };
  return { ok: true, pin: await decryptPin(blob, userId, key) };
}
