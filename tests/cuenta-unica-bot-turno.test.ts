/** Turno del bot con la vinculación de cuenta: sin IA, el teléfono no viaja, y el SÍ solo es de la vinculación si su pregunta fue lo último que se dijo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { LinkRequest, OrderResponse, OrdersClient } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";
import type { InboundTurn } from "../workers/whatsapp-bot/src/turn-types.ts";

const PHONE = "5491100000001";

function setup(opts: { pending?: boolean; link?: (b: LinkRequest) => OrderResponse } = {}) {
  const sent: string[] = [];
  const calls: LinkRequest[] = [];
  const modelCalls: string[] = [];
  const repo: BotRepo = {
    getConversation: async (phone) => (phone === PHONE ? { id: "c1", phone, clientId: null, displayName: "Ana", humanTakeover: false } : null),
    history: async () => [{ direction: "in", body: "hola" }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_portal_recordatorio_horas: 0 }),
    menu: async () => [],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); },
    saveTranscript: async () => {},
    linkQuestionPending: async () => opts.pending ?? false,
  };
  const orders = {
    link: async (b: LinkRequest) => {
      calls.push(b);
      return opts.link?.(b) ?? { ok: true as const, status: 200, data: { ok: true, kind: "asked", reply: "¿Es tu cuenta?" } };
    },
  } as unknown as OrdersClient;
  const run = async (model: string, input: Record<string, unknown>) => {
    modelCalls.push(model);
    if ("response_format" in input) return { response: JSON.stringify({ intent: "otro", confidence: 1 }) };
    return { response: "respuesta del modelo" };
  };
  let n = 0;
  const deps: TurnDeps = { repo, run, transcribe: async () => null, send: async () => `out-${++n}`, appUrl: "https://dely.opsyn.app", log: () => {}, orders };
  return { deps, sent, calls, modelCalls };
}

const turn = (text: string): InboundTurn => ({ phone: PHONE, text, wamids: ["w9"], audios: [], receivedAt: 0 });

describe("vinculación de cuenta en el turno", () => {
  it("«Vincular mi cuenta: CÓDIGO» (mayúsculas, minúsculas o espacios) llama a la app sin IA y contesta lo que ella dice", async () => {
    for (const text of ["Vincular mi cuenta: ABCD2345", "vincular mi cuenta abcd2345", "  VINCULAR MI CUENTA:  abcd 2345 "]) {
      const s = setup();
      assert.equal(await processTurn(turn(text), s.deps), "link", text);
      assert.deepEqual(s.calls, [{ conversationId: "c1", inboundWamid: "w9", step: "code", code: "ABCD2345" }], text);
      assert.deepEqual(s.sent, ["¿Es tu cuenta?"], text);
      assert.equal(s.modelCalls.length, 0, text);
    }
  });

  it("nunca se manda el teléfono a la app", async () => {
    const s = setup();
    await processTurn(turn("Vincular mi cuenta: ABCD2345"), s.deps);
    assert.ok(!JSON.stringify(s.calls).includes(PHONE));
  });

  it("un texto que solo se parece no se interpreta (regex estricta)", async () => {
    for (const text of ["vincular mi cuenta ABCD2345 por favor", "Vincular mi cuenta: ABCD234", "Vincular mi cuenta: ABCD23456", "Vincular mi cuenta: ABCD2O45"]) {
      const s = setup();
      await processTurn(turn(text), s.deps);
      assert.equal(s.calls.length, 0, text);
    }
  });

  it("código inválido: respuesta genérica de la app", async () => {
    const s = setup({ link: () => ({ ok: true, status: 200, data: { ok: true, kind: "invalid", reply: "No pude usar ese código." } }) });
    await processTurn(turn("Vincular mi cuenta: ABCD2345"), s.deps);
    assert.deepEqual(s.sent, ["No pude usar ese código."]);
  });

  it("si la app falla, se avisa sin inventar nada", async () => {
    const s = setup({ link: () => ({ ok: false, kind: "network", status: 0, code: "network", error: "x" }) });
    assert.equal(await processTurn(turn("Vincular mi cuenta: ABCD2345"), s.deps), "link");
    assert.match(s.sent[0], /No pude vincular/);
  });

  it("VINCULAR con la pregunta de vinculación como última pregunta: va a la vinculación, no al modelo", async () => {
    const s = setup({ pending: true, link: () => ({ ok: true, status: 200, data: { ok: true, kind: "confirmed", reply: "Listo" } }) });
    assert.equal(await processTurn(turn("Vincular"), s.deps), "link");
    assert.deepEqual(s.calls, [{ conversationId: "c1", inboundWamid: "w9", step: "answer", answer: "yes" }]);
    assert.deepEqual(s.sent, ["Listo"]);
    assert.equal(s.modelCalls.length, 0);
  });

  it("un SÍ suelto con la pregunta pendiente no vincula: solo recuerda qué escribir", async () => {
    const s = setup({ pending: true });
    assert.equal(await processTurn(turn("Sí"), s.deps), "link");
    assert.equal(s.calls.length, 0);
    assert.match(s.sent[0], /VINCULAR/);
    assert.match(s.sent[0], /NO/);
  });

  it("ráfaga: el código se detecta por línea y VINCULAR repetido cuenta una vez", async () => {
    const a = setup();
    await processTurn(turn("hola\nVincular mi cuenta: ABCD2345"), a.deps);
    assert.deepEqual(a.calls.map((c) => c.step), ["code"]);
    const b = setup({ pending: true });
    await processTurn(turn("vincular\nVINCULAR"), b.deps);
    assert.deepEqual(b.calls.map((c) => (c as { answer?: string }).answer), ["yes"]);
  });

  it("un audio transcrito («[audio] ») también vale", async () => {
    const s = setup({ pending: true });
    await processTurn(turn("[audio] vincular"), s.deps);
    assert.equal((s.calls[0] as { answer?: string }).answer, "yes");
  });

  it("DESVINCULAR es un comando exacto, sin pregunta pendiente", async () => {
    const s = setup({ link: () => ({ ok: true, status: 200, data: { ok: true, kind: "unlinked", reply: "Listo, desvinculamos" } }) });
    assert.equal(await processTurn(turn("DESVINCULAR"), s.deps), "link");
    assert.deepEqual(s.calls, [{ conversationId: "c1", inboundWamid: "w9", step: "unlink" }]);
    const t = setup();
    await processTurn(turn("quiero desvincular mi cuenta"), t.deps);
    assert.equal(t.calls.length, 0);
  });

  it("NO con la pregunta pendiente rechaza", async () => {
    const s = setup({ pending: true, link: () => ({ ok: true, status: 200, data: { ok: true, kind: "rejected", reply: "no unimos nada" } }) });
    await processTurn(turn("no"), s.deps);
    assert.equal(s.calls[0]?.step, "answer");
    assert.equal((s.calls[0] as { answer?: string }).answer, "no");
  });

  it("SÍ sin pregunta de vinculación pendiente (p. ej. confirma un pedido) NO toca la vinculación", async () => {
    const s = setup({ pending: false });
    await processTurn(turn("si"), s.deps);
    assert.equal(s.calls.length, 0);
    assert.ok(s.modelCalls.length > 0);
  });

  it("si la app dice que ya no hay nada que responder, el mensaje sigue el camino normal", async () => {
    const s = setup({ pending: true, link: () => ({ ok: true, status: 200, data: { ok: true, kind: "none", reply: null } }) });
    await processTurn(turn("vincular"), s.deps);
    assert.equal(s.calls.length, 1);
    assert.ok(s.modelCalls.length > 0);
  });

  it("un SÍ dentro de una frase más larga no es la respuesta", async () => {
    const s = setup({ pending: true });
    await processTurn(turn("si quiero una muzza"), s.deps);
    assert.equal(s.calls.length, 0);
  });

  it("VINCULAR explícito fuera de los 10 minutos igual consulta a la app y no va al modelo", async () => {
    const s = setup({ pending: false, link: () => ({ ok: true, status: 200, data: { ok: true, kind: "expired", reply: "La vinculación venció." } }) });
    assert.equal(await processTurn(turn("VINCULAR"), s.deps), "link");
    assert.deepEqual(s.calls, [{ conversationId: "c1", inboundWamid: "w9", step: "answer", answer: "yes" }]);
    assert.deepEqual(s.sent, ["La vinculación venció."]);
    assert.equal(s.modelCalls.length, 0);
  });

  it("un NO suelto fuera de la ventana: si la app dice none o expired sigue su camino normal", async () => {
    for (const kind of ["none", "expired"]) {
      const s = setup({ pending: false, link: () => ({ ok: true, status: 200, data: { ok: true, kind, reply: "x" } }) });
      await processTurn(turn("no"), s.deps);
      assert.equal(s.calls.length, 1, kind);
      assert.ok(!s.sent.includes("x"), kind);
    }
  });
});
