/** Subida de varias fotos a la vez en una sección del sitio: lógica pura, la subida real se inyecta. */
import { MAX_PHOTOS_PER_GROUP } from "./brand-media.ts";

export interface UploadPlan<T> {
  accepted: T[];
  /** Elegidas de más: no entran en el grupo. */
  dropped: number;
}

/** Entran las primeras que caben (en el orden elegido); el resto se avisa y no se sube. */
export function planUploads<T>(files: readonly T[], currentCount: number, max = MAX_PHOTOS_PER_GROUP): UploadPlan<T> {
  const room = Math.max(0, max - currentCount);
  return { accepted: files.slice(0, room), dropped: Math.max(0, files.length - room) };
}

export interface UploadFailure<T> {
  file: T;
  name: string;
  message: string;
}

export interface UploadOutcome<T> {
  /** Direcciones de las subidas que salieron bien, en el orden en que se eligieron. */
  urls: string[];
  failures: UploadFailure<T>[];
}

/** De a una: si una falla se sigue con el resto. `onStart(n, total)` avisa «Subiendo n de total». */
export async function uploadInOrder<T extends { name: string }>(
  files: readonly T[],
  uploadOne: (file: T) => Promise<string>,
  onStart: (current: number, total: number) => void,
): Promise<UploadOutcome<T>> {
  const urls: string[] = [];
  const failures: UploadFailure<T>[] = [];
  for (const [i, file] of files.entries()) {
    onStart(i + 1, files.length);
    try {
      urls.push(await uploadOne(file));
    } catch (err) {
      failures.push({ file, name: file.name, message: err instanceof Error ? err.message : "No se pudo subir la foto." });
    }
  }
  return { urls, failures };
}

/** Suma las subidas a la lista ya releída del sitio, sin repetir ni pasar del máximo, y dice cuántas no entraron. */
export function appendUploaded(current: readonly string[], urls: readonly string[], max = MAX_PHOTOS_PER_GROUP): { list: string[]; left: number } {
  const fresh = urls.filter((u) => !current.includes(u));
  const room = Math.max(0, max - current.length);
  return { list: [...current, ...fresh.slice(0, room)], left: Math.max(0, fresh.length - room) };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function droppedMessage(dropped: number, max = MAX_PHOTOS_PER_GROUP): string | null {
  return dropped > 0 ? `El máximo es de ${max} fotos por grupo: ${plural(dropped, "foto quedó afuera", "fotos quedaron afuera")}. Se suben las que entran.` : null;
}

export function failuresMessage(failures: readonly { name: string }[]): string | null {
  if (failures.length === 0) return null;
  return `${failures.length === 1 ? "No se pudo subir esta foto" : "No se pudieron subir estas fotos"}: ${failures.map((f) => f.name).join(", ")}.`;
}
