import { demoId, type Tables } from "./seed.ts";

const CHAT_ID = demoId(90, 1);

/** Un chat de ejemplo con los tres autores. No va en `buildSeed`: los tests arman sus propias conversaciones sobre el seed vacío. */
export function withSampleChat(tables: Tables): Tables {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const messages: ReadonlyArray<readonly ["in" | "out", "bot" | "local" | "sistema" | null, string, number]> = [
    ["in", null, "Hola, ¿tienen fainá?", 30],
    ["out", "bot", "¡Hola! Sí, tenemos fainá. ¿Querés que te arme el pedido?", 29],
    ["in", null, "Preguntale al local si sale sin sal", 27],
    ["out", "local", "Sí, la hacemos sin sal sin problema.", 25],
    ["out", "sistema", "Tu pedido está en preparación.", 12],
  ];
  return {
    ...tables,
    wa_conversations: [{ id: CHAT_ID, client_phone: "5491100000000", client_id: null, contact_name: "Cliente de ejemplo", state: {}, human_takeover: false, bot_paused_until: null, last_inbound_at: at(27), created_at: at(30), updated_at: at(12) }],
    wa_messages: messages.map(([direction, sender, body, minutesAgo], i) => ({
      id: demoId(90, 2 + i), conversation_id: CHAT_ID, wamid: `demo.${i}`, direction, type: "text", body, status: direction === "out" ? "read" : null, tokens: null, sender, created_at: at(minutesAgo),
    })),
  };
}
