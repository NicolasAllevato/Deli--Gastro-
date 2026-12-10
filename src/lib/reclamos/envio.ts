/**
 * Envío de un mensaje de reclamo al cliente según el proveedor de WhatsApp (mismo criterio que Conversaciones):
 * Meta: texto libre dentro de las 24 h; fuera, la plantilla aprobada. OpenWA: siempre el texto (no tiene plantillas ni ventana).
 */
import { chooseManualSender, OPENWA_SEND_FAILED } from "../whatsapp/manual-sender.ts";
import type { OpenWAConfig } from "../whatsapp/openwa.ts";
import type { WhatsAppProvider } from "../whatsapp/provider.ts";
import { renderPreview, templateByName } from "../whatsapp/templates.ts";
import { dentroDeVentana } from "./mensajes.ts";

/** `texto` es lo que realmente recibió el cliente: el libre, o la plantilla ya renderizada. */
export type EnvioResultado = { ok: true; wamid: string; texto: string } | { ok: false; status: number; error: string };

export interface PlantillaEnvio {
  name: string;
  params: string[];
}

export interface MetaEnvio {
  sendText(to: string, body: string): Promise<string>;
  sendTemplate(to: string, name: string, language: string, params: readonly string[]): Promise<string>;
  listTemplates(): Promise<{ name: string; status: string; language: string }[]>;
}

export interface EnvioDeps {
  provider: WhatsAppProvider;
  openwa: OpenWAConfig | null;
  meta: MetaEnvio | null;
  /** Cliente de OpenWA para una configuración; por defecto el real. */
  openwaClient: (config: OpenWAConfig) => { sendText(to: string, body: string): Promise<string> };
  now?: Date;
}

export const PLANTILLA_LANGUAGE = "es_AR";
export const FUERA_DE_VENTANA = "Pasaron más de 24 h desde el último mensaje del cliente: escribile con una plantilla desde Conversaciones.";
export const plantillaPendiente = (name: string) => `La plantilla «${name}» está pendiente de aprobación en Meta: no se puede avisar fuera de las 24 h hasta que se apruebe.`;
export const plantillaInexistente = (name: string) => `La plantilla «${name}» no está creada en Meta: creala en Admin → Plantillas.`;

async function plantillaAprobada(meta: MetaEnvio, name: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const found = (await meta.listTemplates()).filter((t) => t.name === name && t.language === PLANTILLA_LANGUAGE);
  if (found.length === 0) return { ok: false, error: plantillaInexistente(name) };
  return found.some((t) => t.status === "APPROVED") ? { ok: true } : { ok: false, error: plantillaPendiente(name) };
}

/** `plantilla` es lo que se manda fuera de la ventana de Meta; sin ella (respuesta libre del local) fuera de la ventana da 409. */
export async function enviarMensajeReclamo(
  deps: EnvioDeps,
  conv: { phone: string; lastInboundAt: string | null },
  texto: string,
  plantilla?: PlantillaEnvio,
): Promise<EnvioResultado> {
  const choice = chooseManualSender(deps.provider, deps.openwa, deps.meta);
  if (!choice.ok) return { ok: false, status: choice.status, error: choice.error };
  try {
    if (choice.via === "openwa") return { ok: true, wamid: await deps.openwaClient(choice.config).sendText(conv.phone, texto), texto };
    if (dentroDeVentana(conv.lastInboundAt, deps.now)) return { ok: true, wamid: await choice.client.sendText(conv.phone, texto), texto };
    if (!plantilla) return { ok: false, status: 409, error: FUERA_DE_VENTANA };
    const estado = await plantillaAprobada(choice.client, plantilla.name);
    if (!estado.ok) return { ok: false, status: 409, error: estado.error };
    const wamid = await choice.client.sendTemplate(conv.phone, plantilla.name, PLANTILLA_LANGUAGE, plantilla.params);
    const def = templateByName(plantilla.name);
    return { ok: true, wamid, texto: def ? renderPreview(def, plantilla.params) : texto };
  } catch (error: unknown) {
    return { ok: false, status: 502, error: choice.via === "openwa" ? OPENWA_SEND_FAILED : error instanceof Error && error.name === "WhatsAppApiError" ? error.message : "No se pudo enviar el mensaje." };
  }
}
