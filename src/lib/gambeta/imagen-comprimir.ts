/**
 * Compresión de fotos en el navegador antes de subirlas (las del celular pesan más de 5 MB).
 * Reduce el lado mayor a 1600 px y re-codifica a WEBP (o JPEG si el navegador no soporta WEBP) con calidad 0.8.
 * Solo para el cliente: usa createImageBitmap y canvas.
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_SIDE_PX = 1600;
const QUALITY = 0.8;

export class CompressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompressError";
  }
}

/** Lado mayor ≤ max conservando proporción (nunca agranda). */
export function scaledSize(width: number, height: number, max = MAX_SIDE_PX): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= max) return { width, height };
  const k = max / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export interface CompressOptions {
  maxSide?: number;
  quality?: number;
  maxBytes?: number;
}

export async function compressImage(file: File, { maxSide = MAX_SIDE_PX, quality = QUALITY, maxBytes = MAX_UPLOAD_BYTES }: CompressOptions = {}): Promise<File> {
  if (!file.type.startsWith("image/")) throw new CompressError("El archivo no es una imagen.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new CompressError("No se pudo leer la imagen. Probá con otra foto (JPG, PNG o WEBP).");
  }
  try {
    const { width, height } = scaledSize(bitmap.width, bitmap.height, maxSide);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new CompressError("Tu navegador no pudo procesar la imagen.");
    ctx.drawImage(bitmap, 0, 0, width, height);
    let blob = await toBlob(canvas, "image/webp", quality);
    if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
    if (!blob) throw new CompressError("No se pudo comprimir la imagen.");
    if (blob.size > maxBytes) throw new CompressError(`La foto sigue pesando más de ${maxBytes === MAX_UPLOAD_BYTES ? "5 MB" : `${Math.round(maxBytes / 1024)} KB`} después de comprimirla.`);
    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    const base = file.name.replace(/\.[^.]+$/, "") || "foto";
    return new File([blob], `${base}.${ext}`, { type: blob.type });
  } finally {
    bitmap.close();
  }
}
