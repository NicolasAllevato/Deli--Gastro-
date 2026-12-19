import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LimiterCore, MAX_WINDOW_MS, type LimiterStorage } from "../workers/limites/src/limiter.ts";

class FakeStorage implements LimiterStorage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  alarmSets = 0;
  puts = 0;
  deleted = 0;
  private readonly delayMs: number;
  constructor(delayMs = 0) {
    this.delayMs = delayMs;
  }
  private tick(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }
  async get<T>(key: string): Promise<T | undefined> {
    await this.tick();
    const value = this.data.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }
  async put(key: string, value: unknown): Promise<void> {
    await this.tick();
    this.puts += 1;
    this.data.set(key, structuredClone(value));
  }
  async deleteAll(): Promise<void> {
    this.deleted += 1;
    this.data.clear();
    this.alarm = null;
  }
  async setAlarm(at: number): Promise<void> {
    this.alarmSets += 1;
    this.alarm = at;
  }
}

function setup(delayMs = 0, start = 1_000_000) {
  const storage = new FakeStorage(delayMs);
  const clock = { now: start };
  const core = () => new LimiterCore(storage, () => clock.now);
  return { storage, clock, core };
}

describe("límite de intentos: ventana deslizante", () => {
  it("deja pasar hasta el tope y rechaza el siguiente", async () => {
    const { core } = setup();
    const limiter = core();
    assert.deepEqual([await limiter.hit(3, 60_000), await limiter.hit(3, 60_000), await limiter.hit(3, 60_000)], [true, true, true]);
    assert.equal(await limiter.hit(3, 60_000), false);
  });

  it("el rechazo no suma ni escribe", async () => {
    const { core, storage } = setup();
    const limiter = core();
    await limiter.hit(1, 60_000);
    const puts = storage.puts;
    for (let i = 0; i < 5; i += 1) assert.equal(await limiter.hit(1, 60_000), false);
    assert.equal(storage.puts, puts);
    assert.equal((storage.data.get("s") as { current: number }).current, 1);
  });

  it("en el borde de la ventana todavía pesa la anterior y luego se libera", async () => {
    const { core, clock } = setup(0, 120_000); // inicio exacto de una ventana de 60 s
    const limiter = core();
    await limiter.hit(2, 60_000);
    await limiter.hit(2, 60_000);
    clock.now = 120_000 + 60_000; // inicio de la ventana siguiente: la anterior pesa 100 %
    assert.equal(await limiter.hit(2, 60_000), false);
    clock.now = 180_000 + 30_000; // mitad: pesa 1 de 2, entra un intento
    assert.equal(await limiter.hit(2, 60_000), true);
    assert.equal(await limiter.hit(2, 60_000), false);
    clock.now = 360_000; // dos ventanas completas sin intentos
    assert.equal(await limiter.hit(2, 60_000), true);
  });

  for (const [name, windowMs] of [["15 min", 15 * 60_000], ["1 h", 3_600_000], ["24 h", MAX_WINDOW_MS]] as const) {
    it(`ventana larga de ${name}`, async () => {
      const { core, clock } = setup(0, windowMs * 10);
      const limiter = core();
      assert.equal(await limiter.hit(1, windowMs), true);
      clock.now += windowMs - 1;
      assert.equal(await limiter.hit(1, windowMs), false);
      clock.now = windowMs * 12;
      assert.equal(await limiter.hit(1, windowMs), true);
    });
  }

  it("cada objeto tiene su propio contador", async () => {
    const a = setup();
    const b = setup();
    assert.equal(await a.core().hit(1, 60_000), true);
    assert.equal(await a.core().hit(1, 60_000), false);
    assert.equal(await b.core().hit(1, 60_000), true);
  });

  it("el estado persiste: una instancia nueva sobre el mismo storage sigue contando", async () => {
    const { core } = setup();
    await core().hit(2, 60_000);
    await core().hit(2, 60_000);
    assert.equal(await core().hit(2, 60_000), false);
  });

  it("dos hits simultáneos no pasan el tope", async () => {
    const { core } = setup(2);
    const limiter = core();
    const results = await Promise.all(Array.from({ length: 10 }, () => limiter.hit(3, 60_000)));
    assert.equal(results.filter(Boolean).length, 3);
  });

  it("valida max y windowMs", async () => {
    const { core } = setup();
    const limiter = core();
    for (const max of [0, -1, 1.5, Number.NaN, Number.MAX_VALUE]) await assert.rejects(limiter.hit(max, 1000), RangeError);
    for (const windowMs of [0, -5, 2.5, Number.NaN, MAX_WINDOW_MS + 1]) await assert.rejects(limiter.hit(1, windowMs), RangeError);
    assert.equal(await limiter.hit(1, MAX_WINDOW_MS), true);
  });

  it("un hit que falla no deja la cola trabada", async () => {
    const { core } = setup();
    const limiter = core();
    await assert.rejects(limiter.hit(0, 1000));
    assert.equal(await limiter.hit(1, 1000), true);
  });
});

describe("límite de intentos: alarma", () => {
  it("se programa solo al abrir una ventana, no en cada llamada", async () => {
    const { core, storage, clock } = setup(0, 120_000);
    const limiter = core();
    await limiter.hit(10, 60_000);
    await limiter.hit(10, 60_000);
    await limiter.hit(10, 60_000);
    assert.equal(storage.alarmSets, 1);
    assert.equal(storage.alarm, 120_000 + 2 * 60_000);
    clock.now = 190_000;
    await limiter.hit(10, 60_000);
    assert.equal(storage.alarmSets, 2);
    assert.equal(storage.alarm, 180_000 + 2 * 60_000);
  });

  it("al vencer dos ventanas borra todo", async () => {
    const { core, storage, clock } = setup(0, 120_000);
    await core().hit(1, 60_000);
    clock.now = storage.alarm as number;
    await core().alarm();
    assert.equal(storage.deleted, 1);
    assert.equal(storage.data.size, 0);
  });

  it("si la alarma salta antes de tiempo, se reprograma sin borrar", async () => {
    const { core, storage, clock } = setup(0, 120_000);
    await core().hit(1, 60_000);
    clock.now = 150_000;
    await core().alarm();
    assert.equal(storage.deleted, 0);
    assert.equal(storage.alarm, 240_000);
  });

  it("sin estado la alarma no hace nada", async () => {
    const { core, storage } = setup();
    await core().alarm();
    assert.equal(storage.deleted, 0);
  });

  it("después de limpiar, el contador arranca de cero", async () => {
    const { core, storage, clock } = setup(0, 120_000);
    await core().hit(1, 60_000);
    clock.now = storage.alarm as number;
    await core().alarm();
    assert.equal(await core().hit(1, 60_000), true);
  });
});
