/** Clasificador de origen del pedido (sitio o WhatsApp) y control de derivaciones inventadas por el modelo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { orderOrigin } from "../workers/whatsapp-bot/src/orders/site-order.ts";
import { claimsHandoff } from "../workers/whatsapp-bot/src/bot/draft-checks.ts";
import { draftIssue, processTurn } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { REAL_MESSAGE } from "./helpers/site-fixture.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

describe("orderOrigin: de dónde viene el pedido", () => {
  it("el mensaje real de producción es del sitio", () => {
    assert.equal(orderOrigin(REAL_MESSAGE), "sitio");
  });

  it("con saltos \\r\\n y espacios raros sigue siendo del sitio", () => {
    assert.equal(orderOrigin(REAL_MESSAGE.replace(/\n/g, "\r\n").replace(/ x /g, "\u00a0x\u202f")), "sitio");
  });

  it("el formato viejo y el de una promo suelta también", () => {
    const old = "Pedido web #12\n¡Hola La Gambeta! Quisiera pedir:\n\n• 1 x Promo Baila (1 Muzzarella, 1 Jamón y morrón) — $51.000\n\nEntrega: Retiro en el local";
    const loose = "¡Hola La Gambeta! Quiero pedir la promo *La Rabona* ($36.000):\n• 1 Docena de empanadas";
    assert.equal(orderOrigin(old), "sitio");
    assert.equal(orderOrigin(loose), "sitio");
  });

  it("un pedido escrito a mano o un saludo es de WhatsApp", () => {
    for (const text of ["quiero 2 muzzarellas a Thames 1234", "Hola, quisiera pedir algo", "Pedido web", "• 2 x Muzzarella — $25.000", "sí"]) {
      assert.equal(orderOrigin(text), "whatsapp", text);
    }
  });
});

describe("claimsHandoff: el modelo dice que deriva o que hubo un problema del sistema", () => {
  it("el texto inventado de producción se detecta", () => {
    assert.equal(claimsHandoff("No pude cotizar el pedido por un problema del sistema. Te derivo con el local para que lo tomen."), true);
  });

  it("otras formas de prometer una derivación o un fallo técnico", () => {
    for (const text of [
      "Te paso con una persona del local para que lo revise.",
      "Ya derivé tu pedido al equipo.",
      "Hubo un problema técnico, te contacta el local.",
      "Lo derivamos con un asesor.",
      "Tuvimos una falla del sistema, en breve te escriben.",
    ]) assert.equal(claimsHandoff(text), true, text);
  });

  it("una respuesta normal no se marca", () => {
    for (const text of ["La muzzarella grande sale $25.000.", "Abrimos de 11 a 23 hs.", "Pasame la dirección con la altura, por favor.", "El sistema de puntos suma 10 por pedido."]) {
      assert.equal(claimsHandoff(text), false, text);
    }
  });
});

describe("draftIssue: derivación inventada", () => {
  const repo = { menu: async () => [], zones: async () => [], carta: async () => [] } as unknown as BotRepo;
  const conversation = { id: "c1", phone: "5491100000001", clientId: null, displayName: null, humanTakeover: false };
  const settings = settingsFromConfig({ horario_apertura: "00:00", horario_cierre: "23:59" });

  it("un borrador que promete derivar se descarta como fake_handoff", async () => {
    const issue = await draftIssue("No pude cotizar el pedido por un problema del sistema. Te derivo con el local.", "pedido_nuevo", conversation, { repo, appUrl: "https://x.test" }, settings);
    assert.equal(issue, "fake_handoff");
  });

  it("un borrador normal pasa", async () => {
    assert.equal(await draftIssue("¡Dale! ¿Me pasás la dirección?", "pedido_nuevo", conversation, { repo, appUrl: "https://x.test" }, settings), null);
  });
});

describe("turno completo: derivación inventada por el modelo", () => {
  const PHONE = "5491100000001";
  function run(final: string, text = "que pizzas tienen") {
    const sent: string[] = [];
    let takeover = false;
    const repo = {
      getConversation: async () => ({ id: "c1", phone: PHONE, clientId: null, displayName: "Ana", humanTakeover: takeover }),
      history: async () => [{ direction: "in" as const, body: "hola" }],
      inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
      config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", bot_portal_recordatorio_horas: 0 }),
      menu: async () => [], zones: async () => [], latestOrder: async () => null,
      setTakeover: async () => { takeover = true; },
      saveOutbound: async () => {},
    } as unknown as BotRepo;
    const model = async (_m: string, input: Record<string, unknown>) => ("response_format" in input ? { response: JSON.stringify({ intent: "consulta_menu", confidence: 0.9 }) } : { response: final });
    return processTurn({ phone: PHONE, text, wamids: ["w1"], audios: [], receivedAt: 0 }, { repo, run: model, transcribe: async () => null, send: async (_p, t) => { sent.push(t); return `o${sent.length}`; }, appUrl: "https://x.test", log: () => {} }).then((outcome) => ({ outcome, sent, takeover: () => takeover }));
  }

  it("si el modelo dice que deriva sin haber derivado, no sale su texto ni se deriva", async () => {
    const r = await run("No pude cotizar el pedido por un problema del sistema. Te derivo con el local.");
    assert.equal(r.outcome, "output_blocked");
    assert.equal(r.takeover(), false);
    assert.ok(r.sent.every((t) => !/derivo|problema del sistema|cotizar/i.test(t)));
    assert.equal(r.sent.length, 1);
  });

  it("si el cliente pidió una persona y el modelo solo lo prometió, se deriva de verdad", async () => {
    const r = await run("Sí, te paso con una persona del local.", "prefiero que me lo resuelva una persona");
    assert.equal(r.takeover(), true);
    assert.equal(r.sent.length, 1);
  });

  it("una respuesta normal sale tal cual y no deriva", async () => {
    const r = await run("Tenemos muzzarella, napolitana y fugazzeta.");
    assert.deepEqual(r.sent, ["Tenemos muzzarella, napolitana y fugazzeta."]);
    assert.equal(r.takeover(), false);
  });
});
