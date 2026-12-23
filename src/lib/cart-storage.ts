/**
 * Carrito del portal guardado en el dispositivo (localStorage), para que sobreviva a cerrar la app instalada.
 * Lógica pura sobre un `Storage` inyectable: el estado de React vive en `CartProvider`.
 *
 * - Pertenece a una cuenta (`owner`): otra cuenta en el mismo celular no lo ve. Sin dueño (armado antes de iniciar
 *   sesión) lo adopta quien entre. Cerrar sesión a propósito lo borra (`clearStoredCart`); que la sesión venza, no.
 * - Vence a los 7 días del último cambio. Un dato roto o de otra versión cuenta como carrito vacío; una línea con más opciones de las
 *   que acepta la API se descarta sola, sin tocar el resto.
 */
import { cartLineKey, type CartLine, type CartOption } from "./cart-line.ts";

export const CART_STORAGE_KEY = "deli-gastro-cart:v2";
/** Claves de cuando el carrito vivía en sessionStorage: se migran una vez y se borran. */
const LEGACY_CART_KEY = "deli-gastro-cart";
const LEGACY_REWARD_KEY = "deli-gastro-cart-reward";
export const CART_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_QTY = 20;
/** Líneas que guarda el carrito. La revisión (`cart-check`) acepta hasta esta cantidad: tiene su propio tope, distinto del de crear un pedido. */
export const MAX_CART_LINES = 60;
/** Opciones distintas por línea que acepta la API (`lineOptionSchema`): una línea con más no se puede pedir y no se guarda. */
export const MAX_LINE_OPTIONS = 40;

export interface StoredCart {
  owner: string | null;
  /** ms epoch del último cambio: de acá corren los 7 días. */
  updatedAt: number;
  lines: CartLine[];
  rewardId: string | null;
}

export type CartStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isMoney = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function parseOption(raw: unknown): CartOption | null {
  if (!isObject(raw)) return null;
  const { option_id, qty, name, unitPrice } = raw;
  if (typeof option_id !== "number" || !Number.isInteger(option_id) || option_id < 1) return null;
  if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 100) return null;
  if (typeof name !== "string" || !isMoney(unitPrice)) return null;
  return { option_id, qty, name, unitPrice };
}

const SKIP = Symbol("línea descartada");

/** Una línea válida, `null` si el dato está roto, o `SKIP` si es válida pero imposible de pedir (demasiadas opciones): solo esa línea se descarta. */
function parseLine(raw: unknown): CartLine | null | typeof SKIP {
  if (!isObject(raw)) return null;
  const { id, name, price, image_url, qty } = raw;
  if (typeof id !== "string" || id === "" || typeof name !== "string" || !isMoney(price)) return null;
  if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return null;
  let options: CartOption[] | undefined;
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options)) return null;
    if (raw.options.length > MAX_LINE_OPTIONS) return SKIP;
    const parsed = raw.options.map(parseOption);
    if (parsed.some((o) => o === null)) return null;
    options = parsed as CartOption[];
  }
  const key = cartLineKey(id, options);
  if (raw.key !== undefined && raw.key !== key) return null;
  return { id, name, price, image_url: typeof image_url === "string" ? image_url : "", key, qty, ...(options && options.length > 0 ? { options } : {}) };
}

function parseLines(raw: unknown): CartLine[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_CART_LINES) return null;
  const lines = raw.map(parseLine);
  return lines.some((l) => l === null) ? null : lines.filter((l): l is CartLine => l !== SKIP);
}

/** El carrito guardado en `raw`, o `null` si falta, está roto, es de otra versión o venció. */
export function parseStoredCart(raw: string | null, now: number): StoredCart | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(data) || data.v !== 2) return null;
  const { owner, updatedAt, rewardId } = data;
  if (owner !== null && typeof owner !== "string") return null;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || now - updatedAt > CART_TTL_MS || updatedAt > now + 24 * 3_600_000) return null;
  if (rewardId !== null && typeof rewardId !== "string") return null;
  const lines = parseLines(data.lines);
  return lines === null ? null : { owner, updatedAt, lines, rewardId };
}

export const serializeStoredCart = (cart: StoredCart): string => JSON.stringify({ v: 2, owner: cart.owner, updatedAt: cart.updatedAt, lines: cart.lines, rewardId: cart.rewardId });

/** Carrito de la pestaña vieja (sessionStorage): lo que había se conserva, sin dueño, y arranca sus 7 días hoy. */
function migrateLegacy(session: CartStorage | null, now: number): StoredCart | null {
  if (!session) return null;
  try {
    const raw = session.getItem(LEGACY_CART_KEY);
    const lines = raw ? parseLines(JSON.parse(raw)) : null;
    const rewardId = session.getItem(LEGACY_REWARD_KEY);
    return lines && lines.length > 0 ? { owner: null, updatedAt: now, lines, rewardId } : null;
  } catch {
    return null;
  }
}

function dropLegacy(session: CartStorage | null): void {
  try {
    session?.removeItem(LEGACY_CART_KEY);
    session?.removeItem(LEGACY_REWARD_KEY);
  } catch {
    /* sin acceso a sessionStorage */
  }
}

/** Lee el carrito del dispositivo (con migración de sessionStorage). Un valor roto o vencido se borra. */
export function readStoredCart(local: CartStorage | null, session: CartStorage | null, now: number): StoredCart | null {
  let raw: string | null = null;
  try {
    raw = local?.getItem(CART_STORAGE_KEY) ?? null;
  } catch {
    return migrateLegacy(session, now);
  }
  const parsed = parseStoredCart(raw, now);
  if (parsed) return parsed;
  if (raw !== null) {
    try {
      local?.removeItem(CART_STORAGE_KEY);
    } catch {
      /* se vuelve a intentar en la próxima lectura */
    }
  }
  const migrated = migrateLegacy(session, now);
  if (migrated) {
    writeStoredCart(local, migrated);
    dropLegacy(session);
  }
  return migrated;
}

/** Guarda el carrito; vacío y sin canje = se borra la clave. `false` si el navegador no deja escribir (sigue en memoria). */
export function writeStoredCart(local: CartStorage | null, cart: StoredCart): boolean {
  try {
    if (!local) return false;
    if (cart.lines.length === 0 && cart.rewardId === null) local.removeItem(CART_STORAGE_KEY);
    else local.setItem(CART_STORAGE_KEY, serializeStoredCart(cart));
    return true;
  } catch {
    return false;
  }
}

/** Cerrar sesión a propósito: el carrito de esta cuenta no queda en el celular. */
export function clearStoredCart(local: CartStorage | null, session: CartStorage | null): void {
  try {
    local?.removeItem(CART_STORAGE_KEY);
  } catch {
    /* nada que borrar */
  }
  dropLegacy(session);
}

/**
 * Qué parte del carrito guardado le toca a quien está mirando. `undefined` = todavía no se sabe quién es: se muestra
 * sin tocar nada. Sin dueño lo adopta quien entre; de otra cuenta, no se ve.
 */
export function visibleTo(cart: StoredCart | null, viewer: string | null | undefined): { cart: StoredCart | null; adopt: boolean } {
  if (!cart) return { cart: null, adopt: false };
  if (viewer === undefined || cart.owner === viewer) return { cart, adopt: false };
  if (cart.owner === null) return { cart, adopt: viewer !== null };
  return { cart: null, adopt: false };
}

/** `clearStoredCart` sobre el navegador: lo llaman todos los cierres de sesión a propósito del portal (botón, Perfil, aviso de sesión abierta, baja de cuenta). */
export function clearDeviceCart(): void {
  const { local, session } = browserStorages();
  clearStoredCart(local, session);
}

export function browserStorages(): { local: CartStorage | null; session: CartStorage | null } {
  const pick = (get: () => Storage): CartStorage | null => {
    try {
      return get();
    } catch {
      return null;
    }
  };
  return { local: pick(() => window.localStorage), session: pick(() => window.sessionStorage) };
}
