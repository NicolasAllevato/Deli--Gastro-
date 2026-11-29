/**
 * «Datos del local» hacia el sitio web (`PUT /business`, ver docs/INTEGRACION.md del sitio).
 * Todo lo de armado y comparación es puro: la app manda y el sitio solo recibe lo que cambió.
 */
import { localAddressFrom } from "../fulfillment.ts";
import { GambetaError, type GambetaClient } from "./client.ts";

export interface OpeningHours {
  days: string;
  time: string;
}

/** Campos de `PUT /business` que publica la app (todos opcionales: solo se mandan los que tienen valor). */
export interface BusinessPatch {
  address?: string;
  phone?: string;
  whatsapp_number?: string;
  opening_hours?: OpeningHours[];
  map_lat?: number;
  map_lng?: number;
  maps_url?: string;
}

const LABELS: Readonly<Record<keyof BusinessPatch, string>> = {
  address: "dirección",
  phone: "teléfono",
  whatsapp_number: "WhatsApp",
  opening_hours: "horarios",
  map_lat: "ubicación",
  map_lng: "ubicación",
  maps_url: "link de Google Maps",
};

const DEFAULT_OPEN = "11:00";
const DEFAULT_CLOSE = "23:00";
const FALLBACK_DAYS = "Todos los días";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function finiteNumber(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** «Lun a Dom 11:00 a 23:00» → {days: «Lun a Dom», time: «11:00 a 23:00»}. Sin horas, todo el texto va como horario. */
export function parseHoursSegment(segment: string): OpeningHours | null {
  const text = segment.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const at = text.search(/\d/);
  if (at < 0) return { days: FALLBACK_DAYS, time: text };
  const days = text.slice(0, at).replace(/[\s:,-]+$/, "").trim();
  return { days: days || FALLBACK_DAYS, time: text.slice(at).trim() };
}

/** Horarios para el sitio: el texto libre (tramos separados por «;» o salto de línea) o, si falta, apertura/cierre. */
export function openingHoursFrom(config: Record<string, unknown>): OpeningHours[] {
  const free = str(config.local_horarios_texto);
  if (free) {
    const parsed = free.split(/[;\n]+/).map(parseHoursSegment).filter((h): h is OpeningHours => h !== null);
    if (parsed.length > 0) return parsed;
  }
  const open = str(config.horario_apertura) || DEFAULT_OPEN;
  const close = str(config.horario_cierre) || DEFAULT_CLOSE;
  return [{ days: FALLBACK_DAYS, time: `${open} a ${close}` }];
}

/** Número del bot (`display_phone_number`, ej. «+54 9 11 3084-8283») → solo dígitos con 549…; null si no es un celular argentino válido. */
export function whatsappDigits(display: string | null | undefined): string | null {
  const digits = (display ?? "").replace(/\D/g, "");
  const normalized = /^54(?!9)\d{10}$/.test(digits) ? `549${digits.slice(2)}` : digits;
  return /^549\d{10}$/.test(normalized) ? normalized : null;
}

/**
 * Clave de global_config que habilita publicar el número del bot como WhatsApp del sitio. Apagada por defecto
 * (decisión 2026-11-29): el sitio conserva el número del local hasta que ese número esté conectado al bot por coexistencia.
 */
export const SITE_WHATSAPP_FROM_BOT_KEY = "sitio_whatsapp_del_bot";

/** Lo que la app quiere publicar: solo campos con valor. `whatsapp_number` solo con la clave encendida y número del bot válido. */
export function businessPatchFrom(config: Record<string, unknown>, whatsappNumber?: string | null): BusinessPatch {
  const patch: BusinessPatch = { address: localAddressFrom(config) };
  const phone = str(config.local_telefono);
  if (phone) patch.phone = phone;
  const flag = config[SITE_WHATSAPP_FROM_BOT_KEY];
  const wa = flag === true || flag === "true" ? whatsappDigits(whatsappNumber) : null;
  if (wa) patch.whatsapp_number = wa;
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
  return str(current) === str(wanted);
}

/** Solo lo que difiere de lo que ya tiene el sitio (`GET /business`). */
export function diffBusiness(patch: BusinessPatch, current: Record<string, unknown>): BusinessPatch {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!sameValue(value, current[key])) out[key] = value;
  }
  return out as BusinessPatch;
}

/** Etiquetas legibles de los campos a cambiar (sin repetir: la ubicación son dos campos). */
export function businessFieldLabels(diff: BusinessPatch): string[] {
  return [...new Set((Object.keys(diff) as Array<keyof BusinessPatch>).map((k) => LABELS[k]))];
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
  /** `display_phone_number` del número conectado al bot; null si no se puede leer. */
  readWhatsappNumber(): Promise<string | null>;
}

async function planBusiness(client: GambetaClient, source: BusinessSource): Promise<BusinessPatch> {
  const [config, number, current] = await Promise.all([
    source.readConfig(),
    source.readWhatsappNumber().catch(() => null),
    client.getBusiness(),
  ]);
  return diffBusiness(businessPatchFrom(config, number), current);
}

/** Vista previa: qué se publicaría ahora. Lanza si el sitio no responde (la ruta lo muestra). */
export async function previewBusiness(client: GambetaClient, source: BusinessSource): Promise<BusinessResult> {
  const fields = businessFieldLabels(await planBusiness(client, source));
  return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields };
}

/** Publica los datos del local que cambiaron. Nunca lanza: el error queda en el resultado. */
export async function publishBusiness(client: GambetaClient, source: BusinessSource): Promise<BusinessResult> {
  try {
    const diff = await planBusiness(client, source);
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
