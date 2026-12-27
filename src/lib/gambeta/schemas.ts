/**
 * Esquemas de las respuestas de la API del sitio web de la pizzería (`/api/v1`).
 * Son tolerantes a propósito: un campo extra (passthrough) o uno nuevo no rompe la integración; solo se exige lo que
 * esta app usa para vincular y publicar.
 */
import { z } from "zod";

export const CHANNEL_VISIBILITY = ["salon", "delivery", "ambos"] as const;
export type ChannelVisibility = (typeof CHANNEL_VISIBILITY)[number];

const nullableString = z.string().nullish();
const flag = z.union([z.boolean(), z.number()]).nullish();

export const siteVariantSchema = z
  .object({
    id: z.string(),
    product_id: z.string().optional(),
    label: z.string(),
    unit: nullableString,
    portion_count: z.number().nullish(),
    sort_order: z.number().nullish(),
  })
  .passthrough();

export const sitePriceSchema = z
  .object({
    id: z.string().optional(),
    product_id: z.string().optional(),
    variant_id: z.string().nullish(),
    channel: z.string(),
    amount: z.number().nullish(),
    currency: nullableString,
    active: flag,
  })
  .passthrough();

export const siteProductSchema = z
  .object({
    id: z.string(),
    category_id: z.string().optional(),
    name: z.string(),
    description: nullableString,
    image_url: nullableString,
    active: flag,
    sort_order: z.number().nullish(),
    review_status: nullableString,
    created_at: nullableString,
    variants: z.array(siteVariantSchema).default([]),
    prices: z.array(sitePriceSchema).default([]),
  })
  .passthrough();

export const siteCategorySchema = z
  .object({
    id: z.string(),
    slug: nullableString,
    name: z.string(),
    subtitle: nullableString,
    channel_visibility: z.string().default("ambos"),
    sort_order: z.number().nullish(),
    active: flag,
    products: z.array(siteProductSchema).default([]),
  })
  .passthrough();

export const sitePromotionItemSchema = z
  .object({
    id: z.string().optional(),
    promotion_id: z.string().optional(),
    product_id: z.string().nullish(),
    quantity: z.number().nullish(),
    variant_id: z.string().nullish(),
  })
  .passthrough();

export const sitePromotionSchema = z
  .object({
    id: z.string(),
    slug: nullableString,
    name: z.string(),
    description: nullableString,
    price: z.number().nullish(),
    channel: nullableString,
    active: flag,
    start_at: nullableString,
    end_at: nullableString,
    terms: nullableString,
    image_url: nullableString,
    /** Disponibilidad por día y horario (ver `SiteAvailability`). Ausente = el sitio todavía no la devuelve. */
    availability: z.unknown().optional(),
    /** Qué elige el cliente dentro de la promo (ver `SiteChoice`). Ausente = el sitio todavía no lo devuelve: no se manda. */
    choices: z.unknown().optional(),
    items: z.array(sitePromotionItemSchema).default([]),
  })
  .passthrough();

/** Datos del local en el sitio (`GET /business`). Todo opcional: lo que el sitio agregue pasa sin tocarse. */
export const siteBusinessSchema = z
  .object({
    address: nullableString,
    phone: nullableString,
    whatsapp_number: nullableString,
    whatsapp_link_number: nullableString,
    whatsapp_default_message: nullableString,
    instagram: nullableString,
    delivery_terms: nullableString,
    opening_hours: z.array(z.object({ days: z.string(), time: z.string() }).passthrough()).nullish(),
    map_lat: z.number().nullish(),
    map_lng: z.number().nullish(),
    maps_url: nullableString,
    mercadopago_enabled: z.union([z.boolean(), z.number()]).nullish(),
    legal_name: nullableString,
    legal_cuit: nullableString,
    legal_address: nullableString,
    privacy_email: nullableString,
  })
  .passthrough();

/** Lo que la app puede mandar en `PUT /business` (parcial). */
export const businessPatchSchema = siteBusinessSchema
  .pick({ address: true, phone: true, whatsapp_number: true, whatsapp_link_number: true, whatsapp_default_message: true, instagram: true, delivery_terms: true, opening_hours: true, map_lat: true, map_lng: true, maps_url: true, mercadopago_enabled: true, legal_name: true, legal_cuit: true, legal_address: true, privacy_email: true })
  .partial();

/** Marca y textos del sitio (`GET /brand`): logo y textos editables; el resto (colores, tipografías) pasa sin tocarse. */
export const siteBrandSchema = z
  .object({
    logo_url: nullableString,
    hero_kicker: nullableString,
    hero_lead: nullableString,
    promos_note: nullableString,
    marquee_items: z.array(z.string()).nullish(),
    /** Fotos de la portada (carrusel) y del local: el sitio puede devolver null (= lista vacía). */
    hero_images: z.array(z.string()).nullish(),
    local_images: z.array(z.string()).nullish(),
  })
  .passthrough();

export type SiteVariant = z.infer<typeof siteVariantSchema>;
export type SiteProduct = z.infer<typeof siteProductSchema>;
export type SiteCategory = z.infer<typeof siteCategorySchema>;
export type SitePromotion = z.infer<typeof sitePromotionSchema>;

/** Sobre de la API: `{success:true,data}` o `{success:false,error}`. */
export function envelopeSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("success", [
    z.object({ success: z.literal(true), data }).passthrough(),
    z.object({ success: z.literal(false), error: z.string().optional() }).passthrough(),
  ]);
}

export const catalogSchema = z.array(siteCategorySchema);
export const promotionsSchema = z.array(sitePromotionSchema);

/** Respuesta de `POST /media`. */
export const mediaSchema = z.object({ url: z.string().url(), key: z.string().optional() }).passthrough();
