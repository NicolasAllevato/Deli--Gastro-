import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import "./helpers/alias.ts";
import { ForbiddenError, anon, systemActor } from "../src/lib/data/actor.ts";
import {
  DEVICE_RULE, GLOBAL_KEY, GLOBAL_RULE, IP_RULE, deviceKey, ipKey, lockedMessage, release, reserve, unlockLoginPins,
} from "../src/lib/data/pin-login-lock.ts";

const { evaluateAccess, staffAccessOf } = await import("../src/lib/auth/permissions.ts");

const T0 = new Date("2026-12-05T12:00:00Z");
type Db = ReturnType<typeof createTestDb>;

const failures = async (db: Db, key: string): Promise<number> =>
  (await db.prepare("SELECT failures FROM courier_pin_attempts WHERE key = ?").bind(key).first<{ failures: number }>())?.failures ?? 0;

/** Simula un intento con PIN malo: reserva y, si pasó, "verifica". */
async function attempt(db: Db, ip: string, dev?: string, now = T0): Promise<boolean> {
  const state = await reserve(db, ip, dev, now);
  return !state.locked;
}

describe("bloqueo del login por PIN (reserva atómica)", () => {
  it("dispositivo: 3 intentos y el 4.º se corta con 429 (retryAfter = 30 min)", async () => {
    const db = createTestDb();
    for (let i = 0; i < DEVICE_RULE.max; i++) assert.equal(await attempt(db, "1.1.1.1", "d1"), true);
    const state = await reserve(db, "1.1.1.1", "d1", T0);
    assert.equal(state.locked, true);
    assert.equal(state.retryAfterSec, DEVICE_RULE.lockMs / 1000);
  });

  it("10 requests en paralelo con la misma IP y dispositivo: solo 3 llegan a verificar", async () => {
    const db = createTestDb();
    const results = await Promise.all(Array.from({ length: 10 }, () => attempt(db, "2.2.2.2", "d2")));
    // Con lecturas intercaladas la reserva sobre-bloquea (nunca deja pasar de más).
    assert.ok(results.filter(Boolean).length <= DEVICE_RULE.max);
    assert.equal((await reserve(db, "2.2.2.2", "d2", T0)).locked, true);
  });

  it("sin dispositivo, la IP corta al pasar su máximo (15) y bloquea 10 min", async () => {
    const db = createTestDb();
    const results = await Promise.all(Array.from({ length: 20 }, () => attempt(db, "3.3.3.3")));
    assert.ok(results.filter(Boolean).length <= IP_RULE.max);
    assert.equal((await reserve(db, "3.3.3.3", undefined, T0)).retryAfterSec, IP_RULE.lockMs / 1000);
  });

  it("rotar IP y dispositivo hasta el tope global bloquea a todos y avisa una sola vez", async () => {
    const db = createTestDb();
    let tripped = 0;
    for (let i = 0; i < GLOBAL_RULE.max; i++) {
      const s = await reserve(db, `10.0.0.${i}`, `dev-${i}`, T0);
      assert.equal(s.locked, false);
      if (s.globalTripped) tripped++;
    }
    assert.equal(tripped, 1);
    const next = await reserve(db, "10.9.9.9", "dev-nuevo", T0);
    assert.equal(next.locked, true);
    assert.equal(next.retryAfterSec, GLOBAL_RULE.lockMs / 1000);
    assert.equal(next.globalTripped, false);
  });

  it("20 en paralelo con la misma IP y dispositivo: como máximo 3 llegan a verificar", async () => {
    const db = createTestDb();
    const results = await Promise.all(Array.from({ length: 20 }, () => attempt(db, "11.1.1.1", "d11")));
    assert.ok(results.filter(Boolean).length <= DEVICE_RULE.max);
  });

  it("tope global rotando IPs: todo 429 después y un solo aviso", async () => {
    const db = createTestDb();
    let tripped = 0;
    for (let i = 0; i < GLOBAL_RULE.max; i++) if ((await reserve(db, `12.0.0.${i}`, `dg-${i}`, T0)).globalTripped) tripped++;
    for (let i = 0; i < 5; i++) {
      const s = await reserve(db, `12.1.0.${i}`, `dh-${i}`, T0);
      assert.equal(s.locked, true);
      assert.equal(s.globalTripped, false);
    }
    assert.equal(tripped, 1);
  });

  it("un pedido rechazado por bloqueo de dispositivo o ip no suma al global", async () => {
    const db = createTestDb();
    for (let i = 0; i < DEVICE_RULE.max; i++) await reserve(db, "13.3.3.3", "d13", T0);
    const before = await failures(db, GLOBAL_KEY);
    for (let i = 0; i < 10; i++) assert.equal((await reserve(db, "13.3.3.3", "d13", T0)).locked, true);
    assert.equal(await failures(db, GLOBAL_KEY), before);
    // y lo mismo con la IP bloqueada y dispositivos nuevos
    for (let i = 0; i < IP_RULE.max; i++) await reserve(db, "14.4.4.4", undefined, T0);
    const beforeIp = await failures(db, GLOBAL_KEY);
    for (let i = 0; i < 5; i++) assert.equal((await reserve(db, "14.4.4.4", `dn-${i}`, T0)).locked, true);
    assert.equal(await failures(db, GLOBAL_KEY), beforeIp);
  });

  it("si el bloqueo ya venció, el contador arranca de cero", async () => {
    const db = createTestDb();
    for (let i = 0; i < IP_RULE.max; i++) await reserve(db, "15.5.5.5", undefined, T0);
    assert.equal((await reserve(db, "15.5.5.5", undefined, T0)).locked, true);
    const later = new Date(T0.getTime() + IP_RULE.lockMs + 1000); // bloqueo vencido, ventana de 15 min aún no
    assert.equal((await reserve(db, "15.5.5.5", undefined, later)).locked, false);
    assert.equal(await failures(db, ipKey("15.5.5.5")), 1);
  });

  it("PIN válido tras fallos no suma: borra el dispositivo y devuelve el intento a ip y global", async () => {
    const db = createTestDb();
    await attempt(db, "4.4.4.4", "d4"); // fallo
    await attempt(db, "4.4.4.4", "d4"); // fallo
    assert.equal(await attempt(db, "4.4.4.4", "d4"), true); // intento correcto
    await release(db, "4.4.4.4", "d4");
    assert.equal(await failures(db, deviceKey("d4")), 0);
    assert.equal(await failures(db, ipKey("4.4.4.4")), 2);
    assert.equal(await failures(db, GLOBAL_KEY), 2);
    // un login correcto limpio no deja deuda
    const db2 = createTestDb();
    await reserve(db2, "5.5.5.5", "d5", T0);
    await release(db2, "5.5.5.5", "d5");
    assert.equal(await failures(db2, ipKey("5.5.5.5")), 0);
    await release(db2, "5.5.5.5", "d5"); // nunca baja de 0
    assert.equal(await failures(db2, ipKey("5.5.5.5")), 0);
  });

  it("el bloqueo vigente no se extiende y expira", async () => {
    const db = createTestDb();
    for (let i = 0; i < DEVICE_RULE.max; i++) await attempt(db, "6.6.6.6", "d6");
    const mid = new Date(T0.getTime() + 10 * 60_000);
    assert.equal((await reserve(db, "6.6.6.6", "d6", mid)).retryAfterSec, 20 * 60);
    const later = new Date(T0.getTime() + DEVICE_RULE.lockMs + 60_000);
    assert.equal((await reserve(db, "7.7.7.7", "d6", later)).locked, false);
  });

  it("bloquear un dispositivo no bloquea a otro", async () => {
    const db = createTestDb();
    for (let i = 0; i < DEVICE_RULE.max + 1; i++) await attempt(db, "8.8.8.8", "dA");
    assert.equal(await attempt(db, "9.9.9.9", "dB"), true);
  });

  it("destrabar: exige personal, borra todas las claves de login y deja audit_log", async () => {
    const db = createTestDb();
    for (let i = 0; i < DEVICE_RULE.max; i++) await reserve(db, "16.6.6.6", "d16", T0);
    await db.prepare("INSERT INTO courier_pin_attempts (key, failures, window_start) VALUES ('otra-clave', 1, ?)").bind(T0.toISOString()).run();
    const by = { id: "u-admin", email: "a@x.com" };
    await assert.rejects(unlockLoginPins(db, anon(), by), ForbiddenError);
    assert.equal((await reserve(db, "16.6.6.6", "d16", T0)).locked, true);
    const cleared = await unlockLoginPins(db, systemActor("test"), by);
    assert.equal(cleared, 3);
    assert.equal((await reserve(db, "16.6.6.6", "d16", T0)).locked, false);
    assert.equal(await failures(db, "otra-clave"), 1);
    const audit = await db.prepare("SELECT actor_id FROM audit_log WHERE action = 'courier_pin.unlock'").all<{ actor_id: string }>();
    assert.deepEqual(audit.results.map((r) => r.actor_id), ["u-admin"]);
  });

  it("el endpoint de destrabar pide permiso de edición en Repartidores", () => {
    const access = (perms: Record<string, unknown>) => staffAccessOf({ staff_role: "gerente", permissions: JSON.stringify(perms) });
    const url = "/api/admin/couriers/pin-lock";
    assert.equal(evaluateAccess(access({ pedidos: "view" }), url, "POST").allowed, false);
    assert.equal(evaluateAccess(access({ pedidos: "none" }), url, "POST").allowed, false);
    assert.equal(evaluateAccess(access({ pedidos: "edit" }), url, "POST").allowed, true);
  });

  it("mensaje 429 en español con minutos", () => {
    assert.equal(lockedMessage(1800), "Demasiados intentos. Pedile al local que te habilite o probá en 30 minutos.");
    assert.equal(lockedMessage(30), "Demasiados intentos. Pedile al local que te habilite o probá en 1 minuto.");
  });
});
