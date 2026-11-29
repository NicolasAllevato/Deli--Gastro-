/**
 * Ráfagas del simulacro: junta varios mensajes seguidos del cliente en UN turno, igual que el apilador del bot
 * (ConversationBuffer → combineBatch). Sin red: solo la parte pura del apilador.
 */
import { addMessage, combineBatch, emptyBatch } from "../../workers/whatsapp-bot/src/batching.ts";
import type { InboundTurn } from "../../workers/whatsapp-bot/src/turn-types.ts";

export interface MensajeDeRafaga {
  texto: string;
  wamid: string;
}

/** Turno que recibiría el bot para esos mensajes (separados 1 s entre sí), con todos los wamids. */
export function armarTurnoDeRafaga(phone: string, mensajes: readonly MensajeDeRafaga[], desde = Date.now()): InboundTurn {
  const lote = mensajes.reduce((batch, m, i) => addMessage(batch, { wamid: m.wamid, text: m.texto, at: desde + i * 1_000, kind: "text" }), emptyBatch());
  const turno = combineBatch(lote);
  return { phone, text: turno.text, wamids: turno.wamids, audios: turno.audios, images: turno.images, receivedAt: desde };
}
