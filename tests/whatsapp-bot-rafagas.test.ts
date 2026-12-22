import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { BATCH_POLICY, BufferCore, type Batch, type BufferedTurn } from "../workers/whatsapp-bot/src/batching.ts";
import { historyMessages, joinGreeting, processTurn, stripLeadingHello, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { armarTurnoDeRafaga } from "../scripts/simulador/rafagas.ts";
import { GUIONES_RAFAGAS } from "../scripts/simulador/guiones-rafagas.ts";
import { cleanCustomerName, customerFirstName, templateFirstName } from "../src/lib/customer-name.ts";
import { templateFirstName as workerTemplateFirstName } from "../workers/whatsapp-bot/src/bot/customer-name.ts";
import type { BotRepo, MenuItem } from "../workers/whatsapp-bot/src/repo/types.ts";

/** Storage del Durable Object en memoria, con alarma simulada y reloj manual. */
function fakeBuffer() {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  let now = 1_000_000;
  const start = now;
  const turns: BufferedTurn[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const storage = {
    get: async <T>(key: string) => data.get(key) as T | undefined,
    put: async (a: string | Record<string, unknown>, b?: unknown) => {
      if (typeof a === "string") data.set(a, b);
      else for (const [k, v] of Object.entries(a)) data.set(k, v);
    },
    delete: async (key: string) => data.delete(key),
    setAlarm: async (at: number) => { alarm = at; },
  };
  const core = new BufferCore(storage, async (t) => { turns.push(t); }, () => now, (_m, d) => logs.push(d));
  /** Avanza el reloj hasta `to` disparando la alarma cada vez que vence (como Cloudflare). */
  const advanceTo = async (to: number) => {
    while (alarm !== null && alarm <= to) {
      now = Math.max(now, alarm);
      alarm = null;
      await core.alarm();
    }
    now = to;
  };
  const msg = (id: string, metaAt: number) => ({ wamid: id, text: `m-${id}`, at: metaAt, kind: "text" as const });
  return { core, turns, logs, msg, advanceTo, start, alarm: () => alarm, batch: () => data.get("batch") as Batch | undefined };
}

describe("ConversationBuffer (BufferCore): una respuesta por ráfaga", () => {
  it("política: 4 s de silencio (1,5 s con un audio al final), 20 s de tope, 8 mensajes", () => {
    assert.equal(BATCH_POLICY.quietMs, 4_000);
    assert.equal(BATCH_POLICY.audioQuietMs, 1_500);
    assert.equal(BATCH_POLICY.maxWaitMs, 20_000);
    assert.equal(BATCH_POLICY.maxMessages, 8);
  });

  it("3 mensajes a 0, 1,7 y 2,8 s → un solo flush con los 3", async () => {
    const b = fakeBuffer();
    await b.core.add("549", b.msg("a", 0));
    await b.advanceTo(b.start + 1_700);
    await b.core.add("549", b.msg("b", 0));
    await b.advanceTo(b.start + 2_800);
    await b.core.add("549", b.msg("c", 0));
    // Antes del silencio (2,8 s + 7 s) no sale nada.
    await b.advanceTo(b.start + 2_800 + BATCH_POLICY.quietMs - 1);
    assert.equal(b.turns.length, 0);
    await b.advanceTo(b.start + 2_800 + BATCH_POLICY.quietMs);
    assert.equal(b.turns.length, 1);
    assert.deepEqual(b.turns[0].wamids, ["a", "b", "c"]);
    assert.equal(b.turns[0].text, "m-a\nm-b\nm-c");
    assert.equal(b.logs.at(-1)?.messages, 3);
    assert.equal(b.batch(), undefined);
  });

  it("timestamp de Meta atrasado: igual espera quietMs desde la RECEPCIÓN y no programa alarmas en el pasado", async () => {
    const b = fakeBuffer();
    await b.core.add("549", b.msg("a", b.start - 600_000));
    assert.ok(b.alarm()! >= b.start + BATCH_POLICY.quietMs, "la alarma cuenta desde que llegó, no desde el timestamp de Meta");
    await b.advanceTo(b.start + BATCH_POLICY.quietMs - 1);
    assert.equal(b.turns.length, 0);
    await b.core.add("549", b.msg("b", b.start - 600_000));
    await b.advanceTo(b.start + 2 * BATCH_POLICY.quietMs);
    assert.equal(b.turns.length, 1);
    assert.deepEqual(b.turns[0].wamids, ["a", "b"]);
  });

  it("tope maxWaitMs: si sigue escribiendo, sale a los 20 s desde el primero", async () => {
    const b = fakeBuffer();
    for (let t = 0; t < BATCH_POLICY.maxWaitMs; t += 3_000) {
      await b.advanceTo(b.start + t);
      await b.core.add("549", b.msg(`m${t}`, 0));
    }
    assert.equal(b.turns.length, 0);
    await b.advanceTo(b.start + BATCH_POLICY.maxWaitMs);
    assert.equal(b.turns.length, 1);
    assert.equal(b.turns[0].wamids.length, 7);
  });

  it("lote lleno (8) sale enseguida", async () => {
    const b = fakeBuffer();
    for (let i = 0; i < BATCH_POLICY.maxMessages; i++) await b.core.add("549", b.msg(`x${i}`, 0));
    assert.equal(b.alarm(), b.start);
    await b.advanceTo(b.start);
    assert.equal(b.turns[0].wamids.length, 8);
  });
});

// ---------- turno: saludo + contenido = un solo mensaje ----------

const item = (name: string, price: number, category: string): MenuItem => ({ id: name, name, description: null, price, category });

function world(intent: string, final: string, lastOutbound: Date | null = null) {
  const sent: string[] = [];
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Tata Pérez", humanTakeover: false }),
    history: async () => [{ direction: "in", body: "hola" }, ...sent.map((body) => ({ direction: "out" as const, body }))],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "La Gambeta", agente_nombre: "Gambe", bot_portal_recordatorio_horas: 0 }),
    menu: async () => [item("Muzza", 9000, "Pizzas")],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); },
    saveTranscript: async () => {},
    lastOutboundAt: async () => lastOutbound,
  };
  const seen: string[] = [];
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent, confidence: 0.95 }) };
    seen.push(JSON.stringify(input.messages));
    return { response: final };
  };
  const wire: string[] = [];
  const logs: string[] = [];
  const deps: TurnDeps = {
    repo, run, transcribe: async () => null, send: async (_p, t) => { wire.push(t); return `o-${wire.length}`; },
    appUrl: "https://app.test", log: (m, d) => logs.push(`${m} ${JSON.stringify(d ?? "")}`),
  };
  return { sent, wire, logs, seen, turn: (text: string, wamids = ["w1"]) => processTurn({ phone: "5491170000001", text, wamids, audios: [], receivedAt: 0 }, deps) };
}

describe("turno: una sola burbuja de texto", () => {
  it("saludo + contenido → UNA llamada de envío (saludo arriba, respuesta abajo)", async () => {
    const w = world("saludo", "Sí, hacemos envíos a Belgrano.");
    assert.equal(await w.turn("hola, ¿hacen envíos a Belgrano?"), "answered");
    assert.equal(w.wire.length, 1);
    assert.match(w.wire[0], /^¡Hola, Tata! 👋 Soy Gambe/);
    assert.ok(w.wire[0].endsWith("\n\nSí, hacemos envíos a Belgrano."));
    assert.match(w.sent[0], /^¡Hola, Tata!/, "el saludo queda guardado en el historial");
    assert.equal(w.sent.at(-1), "Sí, hacemos envíos a Belgrano.", "el último mensaje guardado es la respuesta sola");
    assert.ok(w.logs.some((l) => l.startsWith("[whatsapp-bot] flush") && l.includes('"outgoing":1')));
  });

  it("saludo unido: sin segundo «¡Hola!» ni la pregunta del saludo repetida", () => {
    const greeting = "¡Hola! 👋 Soy Gambi, el asistente de La Gambeta. Te ayudo con lo que necesites. ¿Qué querés pedir hoy?\n\nPromos de hoy:\n• X — $1";
    for (const answer of ["¡Hola! Sí, tenemos pizzas.", "¡Buenas! Sí, tenemos pizzas.", "Hola, Tata! Sí, tenemos pizzas.", "Sí, tenemos pizzas."]) {
      const out = joinGreeting(greeting, answer);
      assert.ok(out.includes("Sí, tenemos pizzas."), answer);
      assert.equal(out.match(/hola|buenas/gi)?.length, 1, answer);
      assert.doesNotMatch(out, /¿Qué querés pedir hoy\?/);
    }
    assert.equal(joinGreeting("¡Hola!", "¡Hola!"), "¡Hola!\n\n¡Hola!", "si no queda nada, no se pierde la respuesta");
  });

  it("el saludo del modelo se quita entero, con el nombre y el emoji", () => {
    for (const [from, to] of [
      ["¡Hola, NICOLAS! Hacemos envíos.", "Hacemos envíos."],
      ["¡Hola, María José! 😊 Hoy tenemos promos.", "Hoy tenemos promos."],
      ["Hola Tata, sí llegamos.", "Sí llegamos."],
      ["¡Hola, tenemos pizzas y empanadas!", "Tenemos pizzas y empanadas!"],
      ["Holanda no está en la zona.", "Holanda no está en la zona."],
      ["¡Hola, Tata!", "¡Hola, Tata!"],
    ]) assert.equal(stripLeadingHello(from), to);
  });

  it("en plena charla no vuelve a saludar, salvo que el cliente salude", async () => {
    const answer = "¡Hola, Tata! Sí, llegamos a Barracas.";
    const ongoing = world("consulta_local", answer, new Date(Date.now() - 3 * 60_000));
    await ongoing.turn("envían a barracas?");
    assert.deepEqual(ongoing.wire, ["Sí, llegamos a Barracas."]);
    const greeted = world("consulta_local", answer, new Date(Date.now() - 3 * 60_000));
    await greeted.turn("hola, envían a barracas?");
    assert.deepEqual(greeted.wire, [answer]);
  });

  it("los saludos viejos no llegan al modelo: los copiaba con el nombre en mayúsculas", () => {
    const messages = historyMessages([{ direction: "out", body: "¡Hola, NICOLAS! Llegamos a Barracas." }, { direction: "in", body: "¡Hola! soy yo" }]);
    assert.equal(messages[0].content, "Llegamos a Barracas.");
    assert.match(String(messages[1].content), /¡Hola! soy yo/);
  });

  it("el modelo ve el saludo en el historial mientras arma la respuesta (como cuando salía aparte)", async () => {
    const w = world("consulta_local", "Abrimos a las 19.");
    await w.turn("hola, a qué hora abren?");
    assert.ok(w.seen.length > 0);
    assert.match(w.seen[0], /Soy Gambe/);
    assert.equal(w.wire.length, 1);
  });

  it("solo saludo → el saludo solo", async () => {
    const w = world("saludo", "no se usa");
    assert.equal(await w.turn("hola"), "greeted");
    assert.equal(w.wire.length, 1);
    assert.doesNotMatch(w.wire[0], /no se usa/);
  });

  it("si saludo + respuesta superan el límite de WhatsApp, salen separados", async () => {
    const w = world("saludo", "x".repeat(4_050));
    await w.turn("hola, ¿hacen envíos a Belgrano?");
    assert.equal(w.wire.length, 2);
    assert.ok(w.wire.every((t) => t.length <= 4_096));
  });

  it("ráfaga «buenas» + «tienen empanadas?» + «de qué gustos» → un turno, una respuesta", async () => {
    const w = world("consulta_menu", "Tenemos de carne y de jamón y queso.");
    const turno = armarTurnoDeRafaga("5491170000001", [
      { texto: "buenas", wamid: "a" }, { texto: "tienen empanadas?", wamid: "b" }, { texto: "de qué gustos", wamid: "c" },
    ]);
    assert.deepEqual(turno.wamids, ["a", "b", "c"]);
    assert.equal(turno.text, "buenas\ntienen empanadas?\nde qué gustos");
    await w.turn(turno.text, turno.wamids);
    assert.equal(w.wire.length, 1);
  });
});

describe("simulador: guiones de ráfaga", () => {
  it("hay 3 guiones de ráfaga con varios textos que se combinan con todos los wamids", () => {
    assert.equal(GUIONES_RAFAGAS.length, 3);
    for (const g of GUIONES_RAFAGAS) {
      const rafaga = g.pasos[0].rafaga ?? [];
      assert.ok(rafaga.length >= 3, g.titulo);
      const turno = armarTurnoDeRafaga("549", rafaga.map((texto, i) => ({ texto, wamid: `w${i}` })));
      assert.equal(turno.wamids.length, rafaga.length);
      assert.equal(turno.text, rafaga.join("\n"));
    }
  });
});

// ---------- problema 2: nombre de las plantillas ----------

describe("nombre del parámetro {{1}} de las plantillas", () => {
  it("«Juan 1122546549» → «Juan»", () => {
    assert.equal(cleanCustomerName("Juan 1122546549"), "Juan");
    assert.equal(customerFirstName("Juan 1122546549"), "Juan");
    assert.equal(templateFirstName("Juan 1122546549"), "Juan");
    assert.equal(templateFirstName("PRUEBA · Ana López 11-5555-1234"), "Ana");
  });

  it("sin nombre usable → «cliente» (nunca vacío)", () => {
    for (const name of [null, undefined, "", "   ", "1122546549", "+54 9 11 2254-6549", "- . -", "PRUEBA ·"]) {
      assert.equal(templateFirstName(name), "cliente", String(name));
      assert.equal(workerTemplateFirstName(name), "cliente", String(name));
    }
  });

  it("un nombre normal no cambia", () => {
    assert.equal(cleanCustomerName("María José Pérez"), "María José Pérez");
    assert.equal(templateFirstName("José"), "José");
    assert.equal(templateFirstName("NICOLAS ALLEVATO"), "Nicolas");
    assert.equal(workerTemplateFirstName("maría josé"), "María");
  });
});
