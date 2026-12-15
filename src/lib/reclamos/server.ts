/**
 * Piezas de servidor del flujo de reclamos: aviso por mail, mensajes de WhatsApp al cliente y fotos en R2.
 * Datos SOLO por `@/lib/data`; los bindings que no son D1 (EMAIL, RECLAMOS) se leen del contexto de Cloudflare.
 */
import { createAdminClient } from "@/utils/db/admin";
import { reclamosApp, systemActor, type Actor } from "@/lib/data";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { resolveEmailSender } from "@/lib/daily-summary/email";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { createOpenWAClient, openwaConfigFromEnv } from "@/lib/whatsapp/openwa";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "@/lib/whatsapp/provider";
import { loadOpenAIKey } from "@/lib/agent/settings";
import { avisarYSugerir, type AvisoResultado } from "./notify.ts";
import { ejecutarAgente, type EjecucionResultado } from "./agente.ts";
import { enviarMensajeReclamo, type EnvioDeps, type EnvioResultado as EnvioBase, type PlantillaEnvio } from "./envio.ts";

const APP_URL = () => process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://opsyndely.la-gambeta.com";

/** Agente de reclamos: genera y guarda la sugerencia. Nunca tira. */
export function sugerirReclamo(id: string): Promise<EjecucionResultado> {
  const actor = systemActor("agente de reclamos");
  return ejecutarAgente(id, {
    datos: (rid) => reclamosApp.contextoAgente(actor, rid),
    apiKey: () => loadOpenAIKey(createAdminClient()),
    guardar: (rid, r) => reclamosApp.guardarSugerencia(actor, rid, r),
  });
}

/** Deja trabajo corriendo después de la respuesta (Workers `waitUntil`); fuera de Cloudflare lo espera. */
async function enSegundoPlano(task: Promise<unknown>): Promise<void> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    getCloudflareContext().ctx.waitUntil(task);
  } catch {
    await task.catch(() => undefined);
  }
}

/**
 * Ticket nuevo o actualizado (lo llama el endpoint interno del bot): mail al local (una sola vez por ticket) y, si es un
 * reclamo, sugerencia nueva del agente en segundo plano, así la respuesta al bot no espera a OpenAI. Una consulta sin
 * respuesta lleva su propio mail y no llama a OpenAI (ver `avisarYSugerir`).
 */
export function avisarReclamo(id: string, conversationId: string): Promise<AvisoResultado> {
  const actor = systemActor("aviso de reclamo nuevo (bot)");
  return avisarYSugerir(id, {
    // El ticket tiene que ser de la conversación firmada: el bot no puede pedir avisos de otros tickets.
    contexto: async (rid) => {
      const ctx = await reclamosApp.contextoAviso(actor, rid);
      return ctx && ctx.reclamo.conversation_id === conversationId ? ctx : null;
    },
    sender: async (from) => resolveEmailSender(from, { binding: await getEmailBinding() }),
    marcar: (rid, detalle) => reclamosApp.marcarNotificado(actor, rid, detalle),
    appUrl: APP_URL(),
    sugerir: (rid) => enSegundoPlano(sugerirReclamo(rid)),
  });
}

/** Proveedor de WhatsApp configurado (Meta u OpenWA) listo para `enviarMensajeReclamo`. */
export async function envioDepsActuales(): Promise<EnvioDeps> {
  const db = createAdminClient();
  const { data: providerRow } = await db.from("global_config").select("value").eq("key", WHATSAPP_PROVIDER_KEY).maybeSingle();
  const provider = parseWhatsAppProvider(providerRow?.value);
  return {
    provider,
    openwa: provider === "openwa" ? openwaConfigFromEnv() : null,
    meta: provider === "meta" ? clientFor(await loadWhatsAppSettings(db)) : null,
    openwaClient: createOpenWAClient,
  };
}

export type EnvioResultado = { ok: true } | { ok: false; status: number; error: string };

/**
 * Manda un mensaje al cliente del reclamo por el proveedor configurado (Meta: texto dentro de las 24 h, `plantilla` fuera;
 * OpenWA: siempre el texto) y lo deja en el historial y en la conversación.
 */
export async function enviarAlCliente(actor: Actor, id: string, texto: string, plantilla?: PlantillaEnvio): Promise<EnvioResultado> {
  const conv = await reclamosApp.conversacion(actor, id);
  if (!conv) return { ok: false, status: 404, error: "No se encontró el reclamo." };
  const sent: EnvioBase = await enviarMensajeReclamo(
    await envioDepsActuales(),
    conv,
    texto,
    plantilla,
  );
  if (!sent.ok) return sent;
  await reclamosApp.registrarMensaje(actor, { id, conversationId: conv.conversationId, wamid: sent.wamid, texto: sent.texto });
  return { ok: true };
}

/** Bucket privado de fotos de reclamos (binding `RECLAMOS`). null fuera de Cloudflare o sin binding. */
interface R2Like {
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
}

export async function leerFoto(key: string): Promise<{ body: ReadableStream; contentType: string } | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const bucket = (getCloudflareContext().env as { RECLAMOS?: R2Like }).RECLAMOS;
    const obj = bucket ? await bucket.get(key) : null;
    return obj ? { body: obj.body, contentType: obj.httpMetadata?.contentType ?? "image/jpeg" } : null;
  } catch {
    return null;
  }
}
