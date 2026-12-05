import { openwaConfigFromEnv } from "./openwa.ts";
import { createOpenWAAdmin, openwaWebhookUrl } from "./openwa-admin.ts";
import { OPENWA_NOT_CONFIGURED } from "./manual-sender.ts";
import { safeError } from "./privacy.ts";

export type OpenWAAction = "estado" | "qr" | "iniciar" | "webhook";
export interface ActionResult {
  status: number;
  body: Record<string, unknown>;
}

type Env = Readonly<Record<string, string | undefined>>;

const FAILED: Record<OpenWAAction, string> = {
  estado: "No se pudo consultar el estado de OpenWA.",
  qr: "No se pudo obtener el QR de OpenWA.",
  iniciar: "No se pudo iniciar la sesión de OpenWA.",
  webhook: "No se pudo conectar el webhook de OpenWA.",
};

/**
 * Lógica de las rutas /api/whatsapp/openwa/*: la guarda (dueño, CSRF, rate limit) la hace la ruta antes de llamar acá.
 * Errores con mensaje fijo; el detalle va al log con `safeError`. Nunca devuelve la API key ni el secreto.
 */
export async function runOpenWAAction(
  action: OpenWAAction,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  log: (message: string, detail?: unknown) => void = (m, d) => console.error(m, d),
): Promise<ActionResult> {
  const cfg = openwaConfigFromEnv(env);
  if (!cfg) return { status: 400, body: { error: OPENWA_NOT_CONFIGURED } };
  const admin = createOpenWAAdmin(cfg, fetchImpl);

  try {
    if (action === "estado") return { status: 200, body: { ...(await admin.session()) } };
    if (action === "iniciar") {
      await admin.start();
      return { status: 200, body: { ok: true } };
    }
    if (action === "qr") return { status: 200, body: { ...(await admin.qr()) } };

    const secret = env.OPENWA_WEBHOOK_SECRET?.trim();
    if (!secret) return { status: 400, body: { error: "Falta OPENWA_WEBHOOK_SECRET en el servidor." } };
    return { status: 200, body: { ok: true, ...(await admin.setWebhook(secret, openwaWebhookUrl(env))) } };
  } catch (error: unknown) {
    log(`[openwa] ${action}`, safeError(error));
    return { status: 502, body: { error: FAILED[action] } };
  }
}
