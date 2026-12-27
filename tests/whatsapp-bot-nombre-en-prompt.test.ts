/** La indicación de pedir el nombre llega al prompt del modelo solo cuando hace falta (turn.ts: nameHint). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askNameHint, processTurn } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

const PHONE = "5491100000001";

function run(conversation: { clientId: string | null; displayName: string | null }, text: string, intent: string) {
  const systems: string[] = [];
  const repo = {
    getConversation: async () => ({ id: "c1", phone: PHONE, humanTakeover: false, ...conversation }),
    history: async () => [{ direction: "in" as const, body: text }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", bot_orders_enabled: true }),
    menu: async () => [], zones: async () => [], latestOrder: async () => null,
    setTakeover: async () => {}, saveOutbound: async () => {},
  } as unknown as BotRepo;
  const model = async (_m: string, input: Record<string, unknown>) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent, confidence: 0.95 }) };
    const first = (input.messages as { role: string; content: string }[])[0];
    if (first?.role === "system") systems.push(first.content);
    return { response: "Dale" };
  };
  return processTurn({ phone: PHONE, text, wamids: ["w1"], audios: [], receivedAt: 0 }, { repo, run: model, transcribe: async () => null, send: async () => "o1", orders: { quote: async () => ({ ok: false, kind: "api", status: 422, code: "x", error: "x" }), confirm: async () => ({ ok: false, kind: "api", status: 422, code: "x", error: "x" }), cancel: async () => ({ ok: false, kind: "api", status: 422, code: "x", error: "x" }), status: async () => ({ ok: true, status: 200, data: { ok: true, found: false } }) } as never, appUrl: "https://x.test", log: () => {} }).then(() => systems.join("\n"));
}

describe("el pedido del nombre en el prompt", () => {
  it("un pedido de un cliente sin ficha ni nombre usable lo pide una vez", async () => {
    const prompt = await run({ clientId: null, displayName: null }, "quiero 2 muzzarellas a Thames 1234", "pedido_nuevo");
    assert.match(prompt, /NOMBRE: todavía no sabés el nombre de este cliente/);
  });

  it("con ficha, con nombre de perfil o con otra intención no se agrega", async () => {
    assert.doesNotMatch(await run({ clientId: "cl1", displayName: null }, "quiero 2 muzzarellas a Thames 1234", "pedido_nuevo"), /NOMBRE: todavía/);
    assert.doesNotMatch(await run({ clientId: null, displayName: "Ana" }, "quiero 2 muzzarellas a Thames 1234", "pedido_nuevo"), /NOMBRE: todavía/);
    assert.doesNotMatch(await run({ clientId: null, displayName: null }, "a qué hora abren", "consulta_local"), /NOMBRE: todavía/);
  });

  it("askNameHint: el nombre del pedido del sitio también lo evita", () => {
    const site = "Pedido web\n¡Hola La Gambeta! Quisiera pedir:\n\n• 1 x Muzzarella — $25.000\n\nEntrega: Retiro en el local\nNombre: Ana";
    assert.equal(askNameHint(site, "pedido_nuevo", { clientId: null, contactName: null, displayName: null }), null);
  });
});
