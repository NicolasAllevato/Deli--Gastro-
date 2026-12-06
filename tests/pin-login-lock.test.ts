import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { PIN_LOCK_MS, PIN_MAX_FAILURES } from "../src/lib/data/pin-attempts.ts";
import { clear, isLocked, lockedAmong, lockedMessage, loginPinKeys, recordFailure, successClearKeys } from "../src/lib/data/pin-login-lock.ts";

const T0 = new Date("2026-12-05T12:00:00Z");
const KEYS = loginPinKeys("1.2.3.4", "dev-1");

async function failTimes(db: ReturnType<typeof createTestDb>, n: number, keys = KEYS, now = T0) {
  for (let i = 0; i < n; i++) await recordFailure(db, keys, now);
}

describe("bloqueo del login por PIN", () => {
  it("claves por ip y dispositivo", () => {
    assert.deepEqual(loginPinKeys("1.1.1.1"), ["login-pin:ip:1.1.1.1"]);
    assert.deepEqual(loginPinKeys("1.1.1.1", "d"), ["login-pin:ip:1.1.1.1", "login-pin:dev:d"]);
  });

  it("bloquea al 5.º fallo, no antes, ambas claves", async () => {
    const db = createTestDb();
    await failTimes(db, PIN_MAX_FAILURES - 1);
    assert.equal((await lockedAmong(db, KEYS, T0)).locked, false);
    await failTimes(db, 1);
    for (const k of KEYS) assert.equal((await isLocked(db, k, T0)).locked, true);
    assert.equal((await lockedAmong(db, KEYS, T0)).retryAfterSec, PIN_LOCK_MS / 1000);
  });

  it("login correcto resetea el contador del dispositivo", async () => {
    const db = createTestDb();
    await failTimes(db, PIN_MAX_FAILURES - 1);
    await clear(db, successClearKeys(KEYS));
    await failTimes(db, 1);
    assert.equal((await isLocked(db, KEYS[1], T0)).locked, false);
  });

  it("login correcto NO resetea la clave por IP", async () => {
    const db = createTestDb();
    assert.deepEqual(successClearKeys(KEYS), ["login-pin:dev:dev-1"]);
    await failTimes(db, PIN_MAX_FAILURES - 1);
    await clear(db, successClearKeys(KEYS));
    await failTimes(db, 1);
    assert.equal((await isLocked(db, KEYS[0], T0)).locked, true);
  });

  it("el bloqueo expira", async () => {
    const db = createTestDb();
    await failTimes(db, PIN_MAX_FAILURES);
    const later = new Date(T0.getTime() + PIN_LOCK_MS + 1000);
    assert.equal((await lockedAmong(db, KEYS, later)).locked, false);
    const mid = new Date(T0.getTime() + PIN_LOCK_MS - 60_000);
    assert.equal((await lockedAmong(db, KEYS, mid)).retryAfterSec, 60);
  });

  it("bloquear una ip no bloquea otra", async () => {
    const db = createTestDb();
    await failTimes(db, PIN_MAX_FAILURES, loginPinKeys("9.9.9.9"));
    assert.equal((await lockedAmong(db, loginPinKeys("5.5.5.5"), T0)).locked, false);
  });

  it("mensaje 429 en español con minutos", () => {
    assert.equal(lockedMessage(1800), "Demasiados intentos. Probá de nuevo en 30 minutos.");
    assert.equal(lockedMessage(30), "Demasiados intentos. Probá de nuevo en 1 minuto.");
  });
});
