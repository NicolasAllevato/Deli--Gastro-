import "server-only";
import { cookies } from "next/headers";
import { isDemoMode } from "@/lib/demo/mode";
import { DEMO_LEGAL_COOKIE, LEGAL_BUNDLE_VERSION, legalMarkState } from "./documents.ts";

/**
 * Versión del paquete legal cuyo aviso de cambios hay que mostrar, o null. Solo se muestra a quien tiene una marca
 * válida pero anterior a la vigente: quien ya aceptó la vigente (o todavía no aceptó nada) no lo ve.
 */
export async function legalNoticeVersion(user: { app_metadata?: object } | null): Promise<string | null> {
  if (!user) return null;
  const stored = (user.app_metadata as { legal_version?: unknown } | undefined)?.legal_version;
  const mark = isDemoMode() ? (await cookies()).get(DEMO_LEGAL_COOKIE)?.value : typeof stored === "string" ? stored : null;
  return legalMarkState(mark) === "outdated" ? LEGAL_BUNDLE_VERSION : null;
}
