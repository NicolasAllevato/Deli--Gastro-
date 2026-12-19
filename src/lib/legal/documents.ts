/**
 * Documentos que todo usuario acepta antes de entrar a su portal. Cambiar la `version` de uno obliga a volver a
 * aceptarlo, salvo que la anterior figure en `stillValid`: esos usuarios siguen adentro y solo ven un aviso de cambios.
 */
export const LEGAL_DOCUMENTS = [
  { id: "terminos", version: "2026-10-14", stillValid: [], title: "Términos y condiciones", href: "/terminos", cta: "Acepto los Términos y condiciones" },
  { id: "privacidad", version: "2026-12-19", stillValid: ["2026-10-14", "2026-12-13"], title: "Política de privacidad", href: "/privacidad", cta: "Acepto la Política de privacidad" },
] as const;

export type LegalDocumentId = (typeof LEGAL_DOCUMENTS)[number]["id"];

type LegalDocument = { id: LegalDocumentId; version: string; stillValid: readonly string[] };

const markOf = (versions: Record<LegalDocumentId, string>): string => LEGAL_DOCUMENTS.map((d) => `${d.id}@${versions[d.id]}`).join("|");

/** Marca que el proxy exige en la sesión cuando se aceptó todo en su versión vigente. */
export const LEGAL_BUNDLE_VERSION = LEGAL_DOCUMENTS.map((d) => `${d.id}@${d.version}`).join("|");

/** Cookie del modo demo que reemplaza a `app_metadata.legal_version` de Supabase. */
export const DEMO_LEGAL_COOKIE = "demo_legal";

/** ¿Esta versión de un documento deja entrar? La vigente o una declarada todavía válida. */
function versionIsAccepted(doc: LegalDocument, version: string | undefined): boolean {
  return version === doc.version || (version !== undefined && doc.stillValid.includes(version));
}

/**
 * Estado de la marca de aceptación de la sesión: `current` (todo en su versión vigente), `outdated` (todo válido pero
 * alguna versión es una anterior todavía válida) o `invalid` (ausente, desconocida o con un documento que ya no vale).
 */
export function legalMarkState(mark: string | null | undefined): "current" | "outdated" | "invalid" {
  if (!mark) return "invalid";
  const parts = mark.split("|");
  if (parts.length !== LEGAL_DOCUMENTS.length) return "invalid";
  const byId = new Map<string, string>();
  for (const part of parts) {
    const at = part.indexOf("@");
    if (at <= 0) return "invalid";
    const id = part.slice(0, at);
    if (byId.has(id)) return "invalid";
    byId.set(id, part.slice(at + 1));
  }
  if (!LEGAL_DOCUMENTS.every((d) => versionIsAccepted(d, byId.get(d.id)))) return "invalid";
  return mark === LEGAL_BUNDLE_VERSION ? "current" : "outdated";
}

/** ¿La marca deja entrar al portal? */
export function isLegalMarkValid(mark: string | null | undefined): boolean {
  return legalMarkState(mark) !== "invalid";
}

/** Marca con las versiones que el usuario de verdad aceptó (nunca la vigente si aceptó una anterior). Null si falta alguna. */
export function legalMarkFromStatus(status: LegalStatus): string | null {
  if (!status.complete) return null;
  const versions = {} as Record<LegalDocumentId, string>;
  for (const doc of LEGAL_DOCUMENTS) {
    const version = status.acceptedVersions[doc.id];
    if (!version) return null;
    versions[doc.id] = version;
  }
  return markOf(versions);
}

export interface AcceptanceRow {
  document: string;
  version: string;
  accepted_at: string;
}

export interface LegalStatus {
  complete: boolean;
  pending: LegalDocumentId[];
  /** Fecha de aceptación de la versión que cuenta, por documento. */
  accepted: Partial<Record<LegalDocumentId, string>>;
  /** Versión aceptada que cuenta, por documento: la vigente o, si no, una anterior todavía válida. */
  acceptedVersions: Partial<Record<LegalDocumentId, string>>;
}

export function isLegalDocumentId(value: unknown): value is LegalDocumentId {
  return typeof value === "string" && LEGAL_DOCUMENTS.some((d) => d.id === value);
}

/** Qué documentos tiene aceptados (en su versión vigente o en una todavía válida, la vigente primero) y cuáles faltan. */
export function legalStatus(rows: readonly AcceptanceRow[]): LegalStatus {
  const accepted: Partial<Record<LegalDocumentId, string>> = {};
  const acceptedVersions: Partial<Record<LegalDocumentId, string>> = {};
  for (const doc of LEGAL_DOCUMENTS) {
    const own = rows.filter((r) => r.document === doc.id);
    const hit = own.find((r) => r.version === doc.version) ?? own.find((r) => versionIsAccepted(doc, r.version));
    if (hit) {
      accepted[doc.id] = hit.accepted_at;
      acceptedVersions[doc.id] = hit.version;
    }
  }
  const pending = LEGAL_DOCUMENTS.filter((d) => !accepted[d.id]).map((d) => d.id);
  return { complete: pending.length === 0, pending, accepted, acceptedVersions };
}

/** Solo rutas internas: evita usar `redirectTo` para mandar al usuario a otro sitio. */
export function safeRedirect(target: string | null | undefined): string {
  if (!target || !target.startsWith("/") || target.startsWith("//") || target.includes("\\")) return "/";
  // Los navegadores toleran `/%5Cevil.com`, `/%2Fevil.com` y caracteres de control dentro de la ruta: se mira también decodificada.
  if (/[\u0000-\u001f\u007f]/.test(target)) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return "/";
  }
  if (decoded.startsWith("//") || decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded)) return "/";
  return target;
}
