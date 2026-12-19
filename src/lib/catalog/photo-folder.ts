/** Carga de una carpeta de fotos: filtra lo que no sirve, aplica el tope por tanda y usa la subcarpeta como pista. Sin DOM. */
import { matchPhoto, type MatchProduct, type MatchResult } from "./photo-match.ts";

export const MAX_FOLDER_PHOTOS = 200;

const PHOTO_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface PickedFile {
  name: string;
  type: string;
  /** Solo viene al elegir una carpeta: «Carpeta/Sub/foto.jpg». */
  webkitRelativePath?: string;
}

const pathOf = (f: PickedFile): string => (f.webkitRelativePath ? f.webkitRelativePath : f.name);

/** Archivos o carpetas ocultos (.DS_Store, ._foto.jpg, __MACOSX): los genera el sistema, no son fotos del local. */
export function isHiddenPath(path: string): boolean {
  return path.split(/[\\/]/).some((part) => part.startsWith(".") || part === "__MACOSX");
}

export function isPhotoFile(f: PickedFile): boolean {
  if (isHiddenPath(pathOf(f))) return false;
  const ext = f.name.includes(".") ? f.name.slice(f.name.lastIndexOf(".") + 1).toLowerCase() : "";
  return f.type ? PHOTO_TYPES.has(f.type) : PHOTO_EXTENSIONS.has(ext);
}

export interface PickOutcome<T> {
  accepted: T[];
  /** No son JPG, PNG o WEBP, o están ocultos. */
  ignored: number;
  /** Eran fotos válidas pero no entran en la tanda. */
  overLimit: number;
}

/** `room` = lugares libres en la tanda (el tope menos lo que ya está en revisión). */
export function selectPhotos<T extends PickedFile>(files: readonly T[], room: number): PickOutcome<T> {
  const valid = files.filter(isPhotoFile);
  const free = Math.max(0, room);
  return { accepted: valid.slice(0, free), ignored: files.length - valid.length, overLimit: Math.max(0, valid.length - free) };
}

/** Nombre de la subcarpeta que contiene la foto; vacío si se eligió la carpeta sin subcarpetas. */
export function folderHint(relativePath: string | undefined): string {
  const parts = (relativePath ?? "").split(/[\\/]/).filter(Boolean);
  return parts.length >= 3 ? parts[parts.length - 2] : "";
}

/** Primero el nombre del archivo; si no alcanza, la subcarpeta, y siempre como sugerencia (nunca como coincidencia exacta). */
export function matchWithFolder(fileName: string, relativePath: string | undefined, products: readonly MatchProduct[]): MatchResult {
  const byFile = matchPhoto(fileName, products);
  if (byFile.productId || byFile.kind === "repetido") return byFile;
  const hint = folderHint(relativePath);
  if (!hint) return byFile;
  const byFolder = matchPhoto(`${hint}.jpg`, products);
  return byFolder.productId ? { kind: "sugerida", productId: byFolder.productId, candidates: [] } : byFile;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Aviso para quien eligió las fotos; null si entró todo. */
export function pickNotice(outcome: Pick<PickOutcome<unknown>, "ignored" | "overLimit">, limit = MAX_FOLDER_PHOTOS): string | null {
  const parts: string[] = [];
  if (outcome.ignored > 0) parts.push(`Se ${outcome.ignored === 1 ? "ignoró" : "ignoraron"} ${plural(outcome.ignored, "archivo", "archivos")} que no ${outcome.ignored === 1 ? "es una foto" : "son fotos"} JPG, PNG o WEBP.`);
  if (outcome.overLimit > 0) {
    parts.push(`El máximo es de ${limit} fotos por tanda: ${plural(outcome.overLimit, "foto quedó afuera", "fotos quedaron afuera")}. Subí esas en otra tanda.`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}
