/**
 * «Datos del local» hacia el sitio web (`PUT /business`, ver docs/INTEGRACION.md del sitio).
 * Todo lo de armado y comparación es puro: la app manda y el sitio solo recibe lo que cambió.
 */
import { describeOpenDays, OPEN_DAYS_KEY, parseOpenDays } from "../agent/hours.ts";
import { WHATSAPP_PROVIDER_KEY } from "../whatsapp/provider.ts";
import { localAddressFrom } from "../fulfillment.ts";
import { LEGAL_INFO_KEYS, legalInfoFields, type LegalInfoKey } from "../local-config.ts";
import { availableMethods, PAYMENT_METHODS_KEY, readPaymentMethodsSetting } from "../payments/methods.ts";
import { normalizeInstagram } from "../instagram.ts";
import { GambetaError, type GambetaClient } from "./client.ts";

export { normalizeInstagram };

export interface OpeningHours {
  days: string;
  time: string;
}

/** Campos de `PUT /business` que publica la app (todos opcionales; null = sin dato o borrar). */
export interface BusinessPatch {
  address?: string;
  phone?: string;
  whatsapp_number?: string;
  /** Destino del enlace wa.me del sitio (proveedor activo); null = el sitio usa `whatsapp_number`. */
  whatsapp_link_number?: string | null;
  whatsapp_default_message?: string;
  instagram?: string;
  delivery_terms?: string;
  opening_hours?: OpeningHours[];
  map_lat?: number;
  map_lng?: number;
  maps_url?: string;
  /** El carrito del sitio solo ofrece Mercado Pago con true. */
  mercadopago_enabled?: boolean;
  /** Datos legales: null = borrarlo del sitio. */
  legal_name?: string | null;
  legal_cuit?: string | null;
  legal_address?: string | null;
  privacy_email?: string | null;
}

const LEGAL_SITE_FIELDS = {
  local_razon_social: "legal_name",
  local_cuit: "legal_cuit",
  local_domicilio_legal: "legal_address",
  local_email_datos: "privacy_email",
} as const satisfies Record<LegalInfoKey, keyof BusinessPatch>;
const LEGAL_SITE_KEYS: ReadonlySet<string> = new Set(Object.values(LEGAL_SITE_FIELDS));

/** Claves de config que viajan al sitio como «Datos del local»; el proveedor cuenta porque define el destino del enlace de WhatsApp. */
export const SITE_BUSINESS_KEYS: ReadonlySet<string> = new Set([
  "local_direccion", "local_telefono", "local_whatsapp_mensaje", "local_instagram", "local_condiciones_delivery", "horario_apertura", "horario_cierre", OPEN_DAYS_KEY, "local_lat", "local_lng", "google_maps_url", WHATSAPP_PROVIDER_KEY, PAYMENT_METHODS_KEY, ...LEGAL_INFO_KEYS,
]);

const LABELS: Readonly<Record<keyof BusinessPatch, string>> = {
  address: "dirección",
  phone: "teléfono",
  whatsapp_number: "WhatsApp",
  whatsapp_link_number: "enlace de WhatsApp",
  whatsapp_default_message: "mensaje de WhatsApp",
  instagram: "Instagram",
  delivery_terms: "condiciones de delivery",
  opening_hours: "horarios",
  map_lat: "ubicación",
  map_lng: "ubicación",
  maps_url: "link de Google Maps",
  mercadopago_enabled: "Mercado Pago",
  legal_name: "razón social",
  legal_cuit: "CUIT",
  legal_address: "domicilio legal",
  privacy_email: "mail de datos personales",
};

const DEFAULT_OPEN = "11:00";
const DEFAULT_CLOSE = "23:00";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function finiteNumber(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** «Martes a domingos» → «Martes a Domingos»: el sitio escribe los días con mayúscula en cada nombre (los conectores quedan en minúscula). */
const SITE_LOWER = new Set(["a", "y", "los", "días"]);
export function siteDays(days: string): string {
  return days
    .split(" ")
    .map((w) => (SITE_LOWER.has(w.toLowerCase()) ? w.toLowerCase() : w.replace(/^./, (c) => c.toUpperCase())))
    .join(" ")
    .replace(/^./, (c) => c.toUpperCase());
}

/** Horario para el sitio, siempre de los días de apertura + apertura/cierre: «Martes a Domingos» · «12:00-23:30». */
export function openingHoursFrom(config: Record<string, unknown>): OpeningHours[] {
  const open = str(config.horario_apertura) || DEFAULT_OPEN;
  const close = str(config.horario_cierre) || DEFAULT_CLOSE;
  return [{ days: siteDays(describeOpenDays(parseOpenDays(config[OPEN_DAYS_KEY]))), time: `${open}-${close}` }];
}

/** Número de WhatsApp (ej. «+54 9 11 3084-8283») → solo dígitos con 549…; null si no es un celular argentino válido. */
export function whatsappDigits(display: string | null | undefined): string | null {
  const digits = (display ?? "").replace(/\D/g, "");
  const normalized = /^54(?!9)\d{10}$/.test(digits) ? `549${digits.slice(2)}` : digits;
  return /^549\d{10}$/.test(normalized) ? normalized : null;
}

/** Clave nunca guardada o inválida = no se manda; guardada vacía = null, para que no quede lo viejo publicado. */
function legalPatchFrom(config: Record<string, unknown>): BusinessPatch {
  const patch: BusinessPatch = {};
  for (const key of LEGAL_INFO_KEYS) {
    if (config[key] === undefined) continue;
    const parsed = legalInfoFields[key].safeParse(str(config[key]));
    if (parsed.success) patch[LEGAL_SITE_FIELDS[key]] = parsed.data || null;
  }
  return patch;
}

/**
 * Lo que la app quiere publicar: solo campos con valor (salvo los legales, ver `legalPatchFrom`). El sitio MUESTRA el número del local (`whatsapp_number`) y el
 * enlace va al número del proveedor activo (`whatsapp_link_number`): null si ese proveedor no da número (el sitio cae
 * al del local); undefined si no se pudo leer, para no pisar el enlace por un fallo pasajero. `mpReady` undefined =
 * no se sabe si hay credenciales: Mercado Pago no se toca.
 */
export function businessPatchFrom(config: Record<string, unknown>, providerNumber?: string | null, mpReady?: boolean): BusinessPatch {
  const patch: BusinessPatch = { address: localAddressFrom(config), ...legalPatchFrom(config) };
  if (mpReady !== undefined) {
    const methods = availableMethods(readPaymentMethodsSetting(config[PAYMENT_METHODS_KEY]), mpReady);
    patch.mercadopago_enabled = methods.includes("Mercado Pago");
  }
  const phone = str(config.local_telefono);
  if (phone) patch.phone = phone;
  const shown = whatsappDigits(/^0?\d{10}$/.test(phone.replace(/\D/g, "")) ? `54 9 ${phone.replace(/\D/g, "").slice(-10)}` : phone);
  if (shown) patch.whatsapp_number = shown;
  if (providerNumber !== undefined) patch.whatsapp_link_number = whatsappDigits(providerNumber);
  const message = str(config.local_whatsapp_mensaje);
  if (message) patch.whatsapp_default_message = message;
  const instagram = normalizeInstagram(config.local_instagram);
  if (instagram) patch.instagram = instagram;
  const terms = str(config.local_condiciones_delivery);
  if (terms) patch.delivery_terms = terms;
  patch.opening_hours = openingHoursFrom(config);
  const lat = finiteNumber(config.local_lat);
  const lng = finiteNumber(config.local_lng);
  if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    patch.map_lat = lat;
    patch.map_lng = lng;
  }
  const maps = str(config.google_maps_url);
  if (/^https?:\/\//i.test(maps)) patch.maps_url = maps;
  return patch;
}

function sameValue(wanted: unknown, current: unknown): boolean {
  if (Array.isArray(wanted)) {
    if (!Array.isArray(current)) return false;
    const norm = (list: unknown[]) =>
      JSON.stringify(
        list.map((h) => {
          const row = (h ?? {}) as Record<string, unknown>;
          return [str(row.days), str(row.time)];
        }),
      );
    return norm(wanted) === norm(current);
  }
  if (typeof wanted === "number") return finiteNumber(current) === wanted;
  // Sin el campo, el sitio todavía no lo admite: mandarlo publicaría lo mismo en cada corrida.
  if (typeof wanted === "boolean") return current === undefined || wanted === (current === true || current === 1);
  return str(current) === str(wanted);
}

/** Solo lo que difiere de lo que ya tiene el sitio (`GET /business`). */
export function diffBusiness(patch: BusinessPatch, current: Record<string, unknown>): BusinessPatch {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    // Sin el campo, el sitio todavía no lo admite (ver `sameValue`).
    if (LEGAL_SITE_KEYS.has(key) && current[key] === undefined) continue;
    if (!sameValue(value, current[key])) out[key] = value;
  }
  return out as BusinessPatch;
}

/** Etiquetas legibles de los campos a cambiar (sin repetir: la ubicación son dos campos). */
export function businessFieldLabels(diff: BusinessPatch): string[] {
  return [...new Set((Object.keys(diff) as Array<keyof BusinessPatch>).map((k) => LABELS[k]))];
}

/** Campo del sitio → clave de config de la app, para «Traer del sitio». */
const IMPORT_FIELDS = [
  { site: "whatsapp_default_message", key: "local_whatsapp_mensaje", label: "mensaje de WhatsApp" },
  { site: "instagram", key: "local_instagram", label: "Instagram" },
  { site: "delivery_terms", key: "local_condiciones_delivery", label: "condiciones de delivery" },
] as const;

export interface BusinessImportSource {
  readConfig(): Promise<Record<string, unknown>>;
  writeConfig(rows: Array<{ key: string; value: unknown }>): Promise<void>;
}

export interface BusinessImportResult {
  imported: string[];
  /** Claves de config que se llenaron y su valor (para refrescar la pantalla). */
  values: Record<string, string>;
}

/** «Traer del sitio»: copia a la app mensaje de WhatsApp, Instagram y condiciones de delivery, solo donde la app está vacía. */
export async function importBusinessFromSite(client: GambetaClient, source: BusinessImportSource): Promise<BusinessImportResult> {
  const [config, site] = await Promise.all([source.readConfig(), client.getBusiness()]);
  const rows: Array<{ key: string; value: unknown }> = [];
  const imported: string[] = [];
  for (const f of IMPORT_FIELDS) {
    const value = str(site[f.site]);
    if (value && !str(config[f.key])) {
      rows.push({ key: f.key, value });
      imported.push(f.label);
    }
  }
  if (rows.length > 0) await source.writeConfig(rows);
  return { imported, values: Object.fromEntries(rows.map((r) => [r.key, r.value as string])) };
}

export type BusinessStatus = "publicado" | "sin_cambios" | "error";
export interface BusinessResult {
  status: BusinessStatus;
  /** Campos (en palabras) que se publicaron o se publicarían. */
  fields: string[];
  error?: string;
}

export interface BusinessSource {
  readConfig(): Promise<Record<string, unknown>>;
  /** Número conectado del proveedor activo; null si no hay; lanza si no se pudo leer. */
  readWhatsappNumber(): Promise<string | null>;
  /** ¿Hay credenciales de Mercado Pago para cobrar? Lanza si no se pudo leer. */
  readMercadoPagoReady?(): Promise<boolean>;
}

/** Tope para leer el número del proveedor: si vence se publica sin tocar el enlace en vez de demorar todo. */
export const PROVIDER_NUMBER_TIMEOUT_MS = 4000;

async function readProviderNumber(source: BusinessSource, timeoutMs: number): Promise<string | null | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([source.readWhatsappNumber(), timeout]);
  } catch {
    console.warn("[sitio-publish] no se pudo leer el número del proveedor");
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function readMpReady(source: BusinessSource): Promise<boolean | undefined> {
  try {
    return await source.readMercadoPagoReady?.();
  } catch {
    console.warn("[sitio-publish] no se pudo leer si Mercado Pago tiene credenciales");
    return undefined;
  }
}

async function planBusiness(client: GambetaClient, source: BusinessSource, timeoutMs: number): Promise<BusinessPatch> {
  const [config, number, mpReady, current] = await Promise.all([
    source.readConfig(),
    readProviderNumber(source, timeoutMs),
    readMpReady(source),
    client.getBusiness(),
  ]);
  return diffBusiness(businessPatchFrom(config, number, mpReady), current);
}

/** Vista previa: qué se publicaría ahora. Lanza si el sitio no responde (la ruta lo muestra). */
export async function previewBusiness(client: GambetaClient, source: BusinessSource, timeoutMs = PROVIDER_NUMBER_TIMEOUT_MS): Promise<BusinessResult> {
  const fields = businessFieldLabels(await planBusiness(client, source, timeoutMs));
  return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields };
}

/** Publica los datos del local que cambiaron. Nunca lanza: el error queda en el resultado. */
export async function publishBusiness(client: GambetaClient, source: BusinessSource, timeoutMs = PROVIDER_NUMBER_TIMEOUT_MS): Promise<BusinessResult> {
  try {
    const diff = await planBusiness(client, source, timeoutMs);
    const fields = businessFieldLabels(diff);
    if (fields.length === 0) return { status: "sin_cambios", fields };
    await client.putBusiness(diff as Record<string, unknown>);
    return { status: "publicado", fields };
  } catch (err) {
    const message = err instanceof GambetaError ? err.message : "Error inesperado.";
    return { status: "error", fields: [], error: message.slice(0, 200) };
  }
}

/** Línea de la vista previa / del estado; null si no hay nada que decir. */
export function businessLine(result: BusinessResult): string | null {
  if (result.status === "sin_cambios") return null;
  if (result.status === "error") return `Datos del local: ${result.error ?? "no se pudo publicar"}`;
  return `Datos del local: ${result.fields.join(", ")}`;
}
