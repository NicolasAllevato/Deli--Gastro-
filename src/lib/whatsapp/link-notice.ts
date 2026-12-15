import { enviarMensajeReclamo, type EnvioDeps } from "../reclamos/envio.ts";

/** Aviso al número unido: nombre y mail van tapados porque el WhatsApp puede no ser de la persona dueña de la cuenta. */
export function linkedNoticeText(name: string | null | undefined, email: string | null | undefined): string {
  const initial = ([...(name ?? "").trim()][0] ?? "").toUpperCase() || "•";
  const mail = [...(email ?? "").trim()][0] ?? "•";
  return `Tus puntos y pedidos de este WhatsApp pasaron a la cuenta de ${initial}••• (${mail}•••@…). Si no fuiste vos, escribí DESVINCULAR y avisale al local.`;
}

/**
 * Mejor esfuerzo, nunca tira: el cliente acaba de escribir, así que va dentro de la ventana de 24 h (texto libre).
 * Devuelve false si no pudo enviarlo; la unión ya está hecha.
 */
export async function sendLinkedNotice(deps: EnvioDeps, input: { phone: string; name?: string | null; email?: string | null; now?: Date }): Promise<boolean> {
  try {
    const now = input.now ?? new Date();
    const result = await enviarMensajeReclamo({ ...deps, now }, { phone: input.phone, lastInboundAt: now.toISOString() }, linkedNoticeText(input.name, input.email));
    return result.ok;
  } catch (error: unknown) {
    console.error("[link-notice] aviso al WhatsApp unido", error instanceof Error ? error.message.slice(0, 200) : "error");
    return false;
  }
}
