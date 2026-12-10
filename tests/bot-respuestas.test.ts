import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_RESPUESTAS_KEY, botRespuestasSchema, DEFAULT_RESPUESTAS, renderRespuesta, respuestasFromConfig, RESPUESTAS,
} from "../src/lib/agent/bot-respuestas.ts";
import { REPLIES, orderReply } from "../workers/whatsapp-bot/src/bot/prompts.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

describe("respuestas del bot", () => {
  it("los textos de fábrica son idénticos a los que ya usaba el bot", () => {
    assert.equal(DEFAULT_RESPUESTAS.humano, REPLIES.handoff);
    assert.equal(DEFAULT_RESPUESTAS.audio_no_entendido, REPLIES.audioFailed);
    assert.equal(DEFAULT_RESPUESTAS.no_entendi, REPLIES.unclear);
    assert.equal(DEFAULT_RESPUESTAS.demasiados_mensajes, REPLIES.rateLimited);
    const closed = settingsFromConfig({ horario_apertura: "11:00", horario_cierre: "11:01", modo_pausa: true });
    assert.equal(
      orderReply("https://x", closed),
      `Ahora no estamos tomando pedidos (atendemos ${orderReply("https://x", closed).match(/atendemos (.*)\)\./)?.[1]}). ¿Te ayudo con el menú?`,
    );
    assert.equal(RESPUESTAS.length, 10);
  });

  it("reemplaza variables y deja las que no tienen valor", () => {
    assert.equal(renderRespuesta("Hola {nombre}, #{numero} {otra}", { nombre: "Ana", numero: 12 }), "Hola Ana, #12 {otra}");
  });

  it("lee lo guardado e ignora lo inválido", () => {
    const got = respuestasFromConfig({
      [BOT_RESPUESTAS_KEY]: { humano: "  Ya te atienden  ", no_entendi: "", audio_no_entendido: "hola {raro}", inventada: "x" },
    });
    assert.equal(got.humano, "Ya te atienden");
    assert.equal(got.no_entendi, DEFAULT_RESPUESTAS.no_entendi);
    assert.equal(got.audio_no_entendido, DEFAULT_RESPUESTAS.audio_no_entendido);
    assert.deepEqual(respuestasFromConfig({ [BOT_RESPUESTAS_KEY]: "basura" }), DEFAULT_RESPUESTAS);
  });

  it("valida claves, largo y variables permitidas", () => {
    assert.ok(botRespuestasSchema.safeParse({ reclamo_registrado: "Gracias {nombre}, reclamo #{numero}" }).success);
    assert.ok(!botRespuestasSchema.safeParse({ inventada: "x" }).success);
    assert.ok(!botRespuestasSchema.safeParse({ humano: "   " }).success);
    assert.ok(!botRespuestasSchema.safeParse({ humano: "a".repeat(501) }).success);
    assert.ok(!botRespuestasSchema.safeParse({ humano: "hola {nombre}" }).success);
  });

  it("el bot manda el texto configurado en vez del de fábrica", async () => {
    const sent: string[] = [];
    const repo = {
      getConversation: async (phone: string) => ({ id: "c1", phone, clientId: "cl1", displayName: "Ana", humanTakeover: false }),
      history: async () => [{ direction: "in" as const, body: "hola" }],
      inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
      config: async () => ({ agente_activo: true, bot_portal_recordatorio_horas: 0, [BOT_RESPUESTAS_KEY]: { audio_no_entendido: "Escribime, que no llego a escuchar." } }),
      saveOutbound: async (_c: string, _w: string, body: string) => { sent.push(body); },
      saveTranscript: async () => {},
    } as unknown as BotRepo;
    const deps: TurnDeps = { repo, run: async () => ({ response: "x" }), transcribe: async () => null, send: async () => "o1", appUrl: "https://x", log: () => {} };
    await processTurn({ phone: "5491100000001", text: "[audio:a1]", wamids: ["w1"], audios: [{ wamid: "a1", mediaId: "m1" }], receivedAt: 0 }, deps);
    assert.equal(sent[0], "Escribime, que no llego a escuchar.");
  });
});

describe("respuestas del bot · revisión", () => {
  it("los textos de reclamo_resuelto* son los de las plantillas de Meta", async () => {
    const { TEMPLATES } = await import("../src/lib/whatsapp/templates.ts");
    const vars: Record<string, string[]> = {
      reclamo_resuelto: ["nombre", "numero", "solucion"],
      reclamo_resuelto_puntos: ["nombre", "numero", "solucion", "puntos"],
      reclamo_resuelto_saldo: ["nombre", "numero", "solucion", "monto"],
    };
    for (const [name, names] of Object.entries(vars)) {
      const tpl = TEMPLATES.find((t: { name: string }) => t.name === name);
      assert.ok(tpl, name);
      const expected = tpl.body.replace(/\{\{(\d)\}\}/g, (_: string, n: string) => `{${names[Number(n) - 1]}}`);
      assert.equal(DEFAULT_RESPUESTAS[name as keyof typeof DEFAULT_RESPUESTAS], expected);
    }
  });

  it("reclamo_registrado exige {numero}; las de solo lectura no se guardan", () => {
    assert.ok(!botRespuestasSchema.safeParse({ reclamo_registrado: "Gracias {nombre}" }).success);
    assert.ok(!botRespuestasSchema.safeParse({ reclamo_resuelto: "x" }).success);
    assert.ok(!botRespuestasSchema.safeParse({ pedido_confirmado: "x" }).success);
    assert.equal(respuestasFromConfig({ [BOT_RESPUESTAS_KEY]: { reclamo_registrado: "sin numero" } }).reclamo_registrado, DEFAULT_RESPUESTAS.reclamo_registrado);
  });

  it("renderRespuesta ignora claves heredadas", () => {
    assert.equal(renderRespuesta("{toString}", {}), "{toString}");
  });
});
