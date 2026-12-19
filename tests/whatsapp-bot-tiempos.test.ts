import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTurnTimer, timedRun } from "../workers/whatsapp-bot/src/turn-timings.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { BufferCore, type BufferedTurn, type BufferStorage } from "../workers/whatsapp-bot/src/batching.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";
import type { InboundTurn } from "../workers/whatsapp-bot/src/turn-types.ts";

const PHONE = "5491155550123";
const TEXT = "quiero una muzza para Juramento 1500";

function fakeClock(start = 1_000) {
  let t = start;
  return { now: () => t, tick: (ms: number) => { t += ms; } };
}

describe("medidor de tiempos del turno", () => {
  it("suma cada etapa y cuenta las llamadas al modelo", async () => {
    const clock = fakeClock();
    const timer = createTurnTimer(clock.now);
    timer.start(1_000 - 5_000, 1_000 - 2_000);
    await timer.time("clasificador", async () => clock.tick(120));
    await timer.time("modelo", async () => clock.tick(300));
    await timer.time("modelo", async () => clock.tick(200));
    await timer.time("envio", async () => clock.tick(50));
    assert.deepEqual(timer.summary(), {
      procesoMs: 670, totalMs: 5_670, rafagaMs: 3_000, colaMs: 2_000,
      clasificadorMs: 120, modeloMs: 500, modeloLlamadas: 2, envioMs: 50,
    });
  });

  it("omite lo que no se midió", () => {
    const timer = createTurnTimer(fakeClock().now);
    timer.start(1_000, undefined);
    assert.deepEqual(timer.summary(), { procesoMs: 0, totalMs: 0 });
  });

  it("devuelve el resultado y propaga el error de la tarea medida", async () => {
    const timer = createTurnTimer(fakeClock().now);
    assert.equal(await timer.time("modelo", async () => "ok"), "ok");
    await assert.rejects(timer.time("modelo", async () => { throw new Error("boom"); }), /boom/);
  });

  it("un reloj que falla no rompe ni cambia el resultado", async () => {
    const timer = createTurnTimer(() => { throw new Error("reloj"); });
    assert.equal(await timer.time("envio", async () => 7), 7);
    assert.doesNotThrow(() => timer.start(0, 0));
    assert.doesNotThrow(() => timer.summary());
  });

  it("timedRun sin medidor devuelve la misma función", () => {
    const run = async () => ({});
    assert.equal(timedRun(undefined, "modelo", run), run);
  });
});

describe("el apilador deja la marca de cuándo salió de la ráfaga", () => {
  it("encola flushedAt junto a receivedAt", async () => {
    const store = new Map<string, unknown>();
    let alarm = 0;
    const storage: BufferStorage = {
      get: async <T,>(k: string) => store.get(k) as T | undefined,
      put: async (a: string | Record<string, unknown>, v?: unknown) => { if (typeof a === "string") store.set(a, v); else for (const [k, x] of Object.entries(a)) store.set(k, x); },
      delete: async (k) => store.delete(k),
      setAlarm: async (at) => { alarm = at; },
    };
    let now = 10_000;
    const queued: BufferedTurn[] = [];
    const core = new BufferCore(storage, async (t) => { queued.push(t); }, () => now);
    await core.add(PHONE, { wamid: "w1", text: "hola", type: "text" } as never);
    now = Math.max(alarm, now) + 10;
    await core.alarm();
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.receivedAt, 10_000);
    assert.equal(queued[0]!.flushedAt, now);
  });
});

function world(transcribe: TurnDeps["transcribe"], logs: [string, unknown][]) {
  const repo = {
    getConversation: async (phone: string) => (phone === PHONE ? { id: "conv-secreta-1", phone, clientId: "cl-secreto-1", displayName: "Ana Pérez", humanTakeover: false } : null),
    history: async () => [{ direction: "in", body: TEXT }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_portal_recordatorio_horas: 0 }),
    menu: async () => [{ id: "p1", name: "Muzza", description: null, price: 9000, category: "Pizzas" }],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async () => {},
    saveTranscript: async () => {},
  } as unknown as BotRepo;
  const clock = fakeClock(50_000);
  const run: TurnDeps["run"] = async (_m, input) => {
    clock.tick(400);
    if ("response_format" in input) return { response: JSON.stringify({ intent: "consulta_menu", confidence: 0.9 }) };
    return { response: "Tenemos Muzza a $9.000" };
  };
  const deps: TurnDeps = {
    repo, run, transcribe,
    send: async () => { clock.tick(80); return "out-1"; },
    appUrl: "https://dely.opsyn.app",
    log: (m, d) => logs.push([m, d]),
    timer: createTurnTimer(clock.now),
  };
  return { deps, clock };
}

describe("el turno emite sus tiempos", () => {
  it("una línea de tiempos, solo con números", async () => {
    const logs: [string, unknown][] = [];
    const { deps, clock } = world(async () => null, logs);
    const turn: InboundTurn = { phone: PHONE, text: TEXT, wamids: ["wamid-secreto"], audios: [], receivedAt: clock.now() - 9_000, flushedAt: clock.now() - 4_000 };
    assert.equal(await processTurn(turn, deps), "answered");

    const lines = logs.filter(([m]) => m === "[whatsapp-bot] tiempos");
    assert.equal(lines.length, 1);
    const timings = lines[0]![1] as Record<string, number>;
    assert.equal(timings.rafagaMs, 5_000);
    assert.equal(timings.colaMs, 4_000);
    assert.equal(timings.clasificadorMs, 400);
    assert.equal(timings.modeloMs, 400);
    assert.equal(timings.modeloLlamadas, 1);
    assert.equal(timings.envioMs, 80);
    assert.ok(Object.values(timings).every((v) => typeof v === "number"));

    const serialized = JSON.stringify(lines);
    for (const secret of [PHONE, "Juramento", "muzza", "Ana", "conv-secreta-1", "cl-secreto-1", "wamid-secreto"]) assert.ok(!serialized.includes(secret), secret);
  });

  it("un turno sin marca de ráfaga (encolado antes) omite las esperas y mide el audio", async () => {
    const logs: [string, unknown][] = [];
    const w = world(async (_id, timer) => {
      await timer?.time("descarga", async () => w.clock.tick(30));
      await timer?.time("transcripcion", async () => w.clock.tick(700));
      return "una muzza";
    }, logs);
    const turn: InboundTurn = { phone: PHONE, text: "[audio:a1]", wamids: ["w1"], audios: [{ wamid: "a1", mediaId: "m1" }], receivedAt: 0 };
    await processTurn(turn, w.deps);
    const timings = logs.find(([m]) => m === "[whatsapp-bot] tiempos")![1] as Record<string, number>;
    assert.equal(timings.rafagaMs, undefined);
    assert.equal(timings.colaMs, undefined);
    assert.equal(timings.descargaMs, 30);
    assert.equal(timings.transcripcionMs, 700);
  });

  it("si el log de tiempos falla, el turno igual se responde", async () => {
    const logs: [string, unknown][] = [];
    const { deps } = world(async () => null, logs);
    const failing: TurnDeps = { ...deps, log: (m, d) => { if (m === "[whatsapp-bot] tiempos") throw new Error("log"); logs.push([m, d]); } };
    assert.equal(await processTurn({ phone: PHONE, text: TEXT, wamids: ["w1"], audios: [], receivedAt: 0 }, failing), "answered");
  });
});
