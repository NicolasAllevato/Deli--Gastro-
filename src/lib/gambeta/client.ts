/**
 * Cliente de la API del sitio web de la pizzería (`https://www.la-gambeta.com/api/v1`).
 *
 * - `fetch` inyectable (tests) y timeout con AbortSignal.
 * - La clave (`LA_GAMBETA_API_KEY`, secreto del servidor) solo viaja en el encabezado Authorization: ningún mensaje de
 *   error, log ni respuesta la incluye.
 * - `request` es genérico (GET/POST/PUT/DELETE) para que la Etapa 2 publique cambios sin tocar este archivo.
 */
import { z } from "zod";
import {
  catalogSchema, envelopeSchema, mediaSchema, promotionsSchema, siteBrandSchema, siteBusinessSchema, siteProductSchema,
  type SiteCategory, type SiteProduct, type SitePromotion,
} from "./schemas.ts";

export const GAMBETA_BASE_URL = "https://www.la-gambeta.com/api/v1";
const DEFAULT_TIMEOUT_MS = 10_000;
/** Subir una foto (hasta 5 MB) tarda más que un pedido JSON. */
const MEDIA_TIMEOUT_MS = 60_000;

export type GambetaErrorCode = "sin_clave" | "red" | "timeout" | "http" | "formato" | "rechazado";

export class GambetaError extends Error {
  readonly code: GambetaErrorCode;
  readonly status?: number;
  constructor(code: GambetaErrorCode, message: string, status?: number) {
    super(message);
    this.name = "GambetaError";
    this.code = code;
    this.status = status;
  }
}

export interface GambetaClientOptions {
  apiKey: string | null | undefined;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Lee la clave como el resto de los secretos del servidor (process.env; en producción es un secreto del Worker). */
export function readGambetaApiKey(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const key = env.LA_GAMBETA_API_KEY?.trim();
  return key ? key : null;
}

/** Saca la clave de cualquier texto antes de mostrarlo (defensa extra). */
function scrub(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("[clave]") : text;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

export interface GambetaClient {
  hasKey: boolean;
  request<T extends z.ZodType>(method: Method, path: string, schema: T, body?: unknown, timeoutOverrideMs?: number): Promise<z.infer<T>>;
  getCatalog(): Promise<SiteCategory[]>;
  getPromotions(): Promise<SitePromotion[]>;
  getBusiness(): Promise<Record<string, unknown>>;
  /** `PUT /products/:id`. `prices[]` y `variants[]` REEMPLAZAN la lista completa en el sitio. */
  putProduct(id: string, body: Record<string, unknown>): Promise<unknown>;
  putPromotion(id: string, body: Record<string, unknown>): Promise<unknown>;
  /** `PUT /business`: cambio parcial de los datos del local (solo los campos que se mandan). */
  putBusiness(body: Record<string, unknown>): Promise<unknown>;
  /** `GET /brand`: logo y textos del sitio. */
  getBrand(): Promise<Record<string, unknown>>;
  /** `PUT /site-texts`: lema, bajada, marquesina y nota de promos (el sitio conserva lo que no se manda). */
  putSiteTexts(body: Record<string, unknown>): Promise<unknown>;
  /** `PUT /brand` parcial: logo o UNA lista de fotos (lista completa y ordenada). Un campo en null lo BORRA en el sitio: nunca se manda. */
  putBrand(body: { logo_url?: string; hero_images?: string[]; local_images?: string[] }): Promise<unknown>;
  /** `POST /products`. Devuelve `null` si el sitio respondió 2xx pero con un cuerpo que no se reconoce (el producto SÍ pudo crearse). */
  createProduct(body: Record<string, unknown>): Promise<SiteProduct | null>;
  /** `POST /categories`: alta de una categoría (devuelve su id). */
  createCategory(body: Record<string, unknown>): Promise<{ id: string }>;
  /** `PUT /categories/:id`: cambio parcial (nombre, subtítulo, activa, orden). */
  putCategory(id: string, body: Record<string, unknown>): Promise<unknown>;
  /** `POST /media` (multipart): devuelve la URL que va en `image_url`. */
  uploadMedia(file: { bytes: ArrayBuffer; contentType: string; filename: string }, folder: "products" | "promos" | "brand" | "gallery"): Promise<{ url: string; key?: string }>;
}

/** Busca el producto creado en la respuesta del POST: `data`, `data.data` o `data.product` (el sitio no documenta el formato). */
export function extractCreatedProduct(data: unknown): SiteProduct | null {
  const inner = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  for (const candidate of [data, inner?.data, inner?.product]) {
    const parsed = siteProductSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function createGambetaClient(opts: GambetaClientOptions): GambetaClient {
  const apiKey = opts.apiKey?.trim() ?? "";
  const base = (opts.baseUrl ?? GAMBETA_BASE_URL).replace(/\/$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request<T extends z.ZodType>(method: Method, path: string, schema: T, body?: unknown, timeoutOverrideMs?: number): Promise<z.infer<T>> {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    if (!apiKey) throw new GambetaError("sin_clave", "Falta la clave de la API del sitio web (LA_GAMBETA_API_KEY).");
    if (!path.startsWith("/")) throw new GambetaError("formato", "Ruta inválida para la API del sitio web.");
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: "application/json",
          // En multipart el content-type (con su boundary) lo arma fetch.
          ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: isForm ? (body as FormData) : JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutOverrideMs ?? timeoutMs),
        // Workers solo acepta "follow" o "manual" («error» tira TypeError y nunca sale el pedido). Con "manual",
        // una redirección llega como 3xx (no ok) y se informa como error HTTP: no se sigue a otro host con la clave.
        redirect: "manual",
      });
    } catch (err) {
      console.error("[gambeta] fetch", err instanceof Error ? scrub(`${err.name}: ${err.message}`, apiKey) : "error");
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new GambetaError(
        timedOut ? "timeout" : "red",
        timedOut ? "El sitio web tardó demasiado en responder." : "No se pudo conectar con el sitio web.",
      );
    }
    const json: unknown = await res.json().catch(() => null);
    const envelope = envelopeSchema(schema).safeParse(json);
    const failedBody = envelope.success && envelope.data.success === false ? envelope.data : null;
    if (!res.ok || failedBody) {
      const detail = failedBody?.error;
      const msg = detail ? `El sitio web rechazó el pedido: ${detail}` : `El sitio web respondió con error ${res.status}.`;
      throw new GambetaError(res.status === 401 || res.status === 403 ? "rechazado" : "http", scrub(msg, apiKey), res.status);
    }
    if (!envelope.success || envelope.data.success !== true) {
      throw new GambetaError("formato", "El sitio web respondió con un formato inesperado.");
    }
    return envelope.data.data as z.infer<T>;
  }

  return {
    hasKey: apiKey.length > 0,
    request,
    getCatalog: () => request("GET", "/catalog?all=1", catalogSchema),
    getPromotions: () => request("GET", "/promotions?all=1", promotionsSchema),
    getBusiness: () => request("GET", "/business", siteBusinessSchema),
    putProduct: (id, body) => request("PUT", `/products/${encodeURIComponent(id)}`, z.unknown(), body),
    putPromotion: (id, body) => request("PUT", `/promotions/${encodeURIComponent(id)}`, z.unknown(), body),
    putBusiness: (body) => request("PUT", "/business", z.unknown(), body),
    getBrand: async () => (await request("GET", "/brand", siteBrandSchema.nullable())) ?? {},
    putSiteTexts: (body) => request("PUT", "/site-texts", z.unknown(), body),
    putBrand: (body) => request("PUT", "/brand", z.unknown(), body),
    createProduct: async (body) => {
      try {
        return extractCreatedProduct(await request("POST", "/products", z.unknown(), body));
      } catch (err) {
        // 2xx con un cuerpo irreconocible: no es un fallo, el llamador relee el catálogo para vincular.
        if (err instanceof GambetaError && err.code === "formato") return null;
        throw err;
      }
    },
    createCategory: (body) => request("POST", "/categories", z.object({ id: z.string() }).passthrough(), body),
    putCategory: (id, body) => request("PUT", `/categories/${encodeURIComponent(id)}`, z.unknown(), body),
    uploadMedia: (file, folder) => {
      const form = new FormData();
      form.set("file", new Blob([file.bytes], { type: file.contentType }), file.filename);
      form.set("folder", folder);
      return request("POST", "/media", mediaSchema, form, Math.max(timeoutMs, MEDIA_TIMEOUT_MS));
    },
  };
}
