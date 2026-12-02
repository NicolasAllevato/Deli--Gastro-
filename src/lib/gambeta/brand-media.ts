/**
 * Fotos de la portada y del local del sitio web (`/brand`): lógica pura, sin red.
 * El sitio guarda cada grupo como una lista completa y ordenada; `PUT /brand` es parcial, pero un campo en `null`
 * lo BORRA, así que el cuerpo lleva únicamente el grupo editado y siempre como arreglo.
 */
export const MAX_PHOTOS_PER_GROUP = 12;
export const PHOTO_GROUPS = ["hero_images", "local_images"] as const;
export type PhotoGroup = (typeof PHOTO_GROUPS)[number];

export class BrandMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrandMediaError";
  }
}

export interface BrandPhotos {
  hero_images: string[];
  local_images: string[];
}

export function isPhotoGroup(value: unknown): value is PhotoGroup {
  return typeof value === "string" && (PHOTO_GROUPS as readonly string[]).includes(value);
}

export function isHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}

function cleanList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];
}

/** Lee `GET /brand`: una lista ausente o null cuenta como vacía. */
export function parseBrandPhotos(brand: Record<string, unknown> | null | undefined): BrandPhotos {
  return { hero_images: cleanList(brand?.hero_images), local_images: cleanList(brand?.local_images) };
}

/** Valida una lista completa antes de publicarla: solo https, sin repetidas, hasta 12. */
export function validatePhotoList(urls: unknown): string[] {
  if (!Array.isArray(urls)) throw new BrandMediaError("La lista de fotos no es válida.");
  if (urls.length > MAX_PHOTOS_PER_GROUP) throw new BrandMediaError(`Hasta ${MAX_PHOTOS_PER_GROUP} fotos por grupo.`);
  const seen = new Set<string>();
  for (const u of urls) {
    if (!isHttpsUrl(u)) throw new BrandMediaError("Todas las fotos deben ser direcciones https.");
    if (seen.has(u)) throw new BrandMediaError("Hay una foto repetida en la lista.");
    seen.add(u);
  }
  return [...urls] as string[];
}

export function addPhoto(list: readonly string[], url: string): string[] {
  if (list.length >= MAX_PHOTOS_PER_GROUP) throw new BrandMediaError(`Ya hay ${MAX_PHOTOS_PER_GROUP} fotos en este grupo.`);
  if (!isHttpsUrl(url)) throw new BrandMediaError("La foto debe ser una dirección https.");
  return [...list, url];
}

export function removePhoto(list: readonly string[], index: number): string[] {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return [...list];
  return list.filter((_, i) => i !== index);
}

/** Mueve una foto una posición (-1 izquierda, +1 derecha); en los bordes no cambia nada. */
export function movePhoto(list: readonly string[], index: number, delta: -1 | 1): string[] {
  const to = index + delta;
  if (!Number.isInteger(index) || index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** Cuerpo del `PUT /brand`: solo el grupo editado, siempre como arreglo (nunca null ni el otro grupo). */
export function buildBrandPutBody(group: PhotoGroup, urls: readonly string[]): { hero_images: string[] } | { local_images: string[] } {
  const list = validatePhotoList([...urls]);
  return group === "hero_images" ? { hero_images: list } : { local_images: list };
}
