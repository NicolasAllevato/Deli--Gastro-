import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createDemoDb } from "./helpers/demo-db.ts";

const KEY = randomBytes(32).toString("base64");
process.env.COURIER_PIN_SECRET = "test-secret";
process.env.COURIER_PIN_KEY = KEY;
// La base de prueba es la de la demo: no tiene la tabla de habilitaciones.
process.env.NEXT_PUBLIC_DEMO_MODE = "true";

const { encryptPin, decryptPin, pinKeyB64 } = await import("../src/lib/courier-pin-crypto.ts");
const { createCourier, changeCourierPin, renameCourier, revealCourierPin, listCouriers, findCourierByPin, hashPin } =
  await import("../src/lib/courier-pins.ts");
import type { CourierAuth } from "../src/lib/courier-pins.ts";

const USER = "00000000-0000-4000-8000-000000000001";

function fakeAuth(names: Map<string, string> = new Map(), failRename = false): CourierAuth {
  let n = 0;
  return {
    async rename(id, name) {
      if (failRename) return "falló";
      names.set(id, name);
      return null;
    },
    async createUser() { n += 1; return { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` }; },
    async setBlocked() { return null; },
  };
}

describe("cifrado del PIN", () => {
  it("cifra y descifra, con IV distinto cada vez", async () => {
    const a = await encryptPin("0420", USER, KEY);
    const b = await encryptPin("0420", USER, KEY);
    assert.notEqual(a, b);
    assert.ok(!a.includes("0420"));
    assert.equal(await decryptPin(a, USER, KEY), "0420");
  });

  it("no descifra con otra clave, otro repartidor o datos alterados", async () => {
    const blob = await encryptPin("1234", USER, KEY);
    assert.equal(await decryptPin(blob, USER, randomBytes(32).toString("base64")), null);
    assert.equal(await decryptPin(blob, "00000000-0000-4000-8000-000000000002", KEY), null);
    assert.equal(await decryptPin(blob.slice(0, -4) + "AAAA", USER, KEY), null);
    assert.equal(await decryptPin("basura", USER, KEY), null);
  });

  it("rechaza claves que no son de 32 bytes y sin clave no hay cifrado (salvo demo)", async () => {
    await assert.rejects(encryptPin("1234", USER, Buffer.from("corta").toString("base64")), /32 bytes/);
    assert.equal(pinKeyB64({} as unknown as NodeJS.ProcessEnv), null);
    assert.ok(pinKeyB64({ NEXT_PUBLIC_DEMO_MODE: "true" } as unknown as NodeJS.ProcessEnv));
  });
});

describe("ver, resetear y editar repartidores", () => {
  it("al crear guarda la copia cifrada y el admin la puede ver; el listado no la expone", async () => {
    const { db, store } = createDemoDb();
    const res = await createCourier(db, fakeAuth(), { name: "Ana", pin: "4821" });
    assert.ok(res.ok);
    const row = store.couriers.find((r) => r.name === "Ana") as Record<string, unknown>;
    assert.equal(typeof row.pin_encrypted, "string");
    assert.ok(!String(row.pin_encrypted).includes("4821"));
    assert.deepEqual(await revealCourierPin(db, res.courier.userId), { ok: true, pin: "4821" });
    const listed = JSON.stringify(await listCouriers(db));
    for (const secret of ["pin_hash", "pin_encrypted", "4821"]) assert.ok(!listed.includes(secret), secret);
    // El listado solo dice cuántos dígitos tiene (para marcar los de 4 a resetear).
    assert.equal((await listCouriers(db)).find((c) => c.name === "Ana")?.pinDigits, 4);
  });

  it("resetear genera un PIN nuevo, actualiza hash y cifrado, y mantiene la unicidad", async () => {
    const { db } = createDemoDb();
    const auth = fakeAuth();
    const ana = await createCourier(db, auth, { name: "Ana", pin: "1111" });
    const beto = await createCourier(db, auth, { name: "Beto", pin: "2222" });
    assert.ok(ana.ok && beto.ok);

    const reset = await changeCourierPin(db, ana.courier.userId);
    assert.ok(reset.ok);
    assert.match(reset.pin, /^\d{6}$/, "el reseteo siempre genera 6 dígitos");
    assert.equal((await listCouriers(db)).find((c) => c.name === "Ana")?.pinDigits, 6);
    assert.notEqual(reset.pin, "2222");
    assert.deepEqual(await revealCourierPin(db, ana.courier.userId), { ok: true, pin: reset.pin });
    assert.equal((await findCourierByPin(db, reset.pin))?.name, "Ana");

    const dup = await changeCourierPin(db, ana.courier.userId, "2222");
    assert.equal(dup.ok ? null : dup.status, 409);
  });

  it("repartidor sin copia cifrada (anterior a la 030) devuelve pin null", async () => {
    const { db, store } = createDemoDb();
    store.couriers.push({
      user_id: USER, name: "Viejo", pin_hash: hashPin("9999"), active: true,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    } as (typeof store.couriers)[number]);
    assert.deepEqual(await revealCourierPin(db, USER), { ok: true, pin: null });
    const missing = await revealCourierPin(db, "00000000-0000-4000-8000-00000000ffff");
    assert.equal(missing.ok ? null : missing.status, 404);
  });

  it("edita el nombre", async () => {
    const { db } = createDemoDb();
    const res = await createCourier(db, fakeAuth(), { name: "Ana", pin: "3333" });
    assert.ok(res.ok);
    const renamed = await renameCourier(db, fakeAuth(), res.courier.userId, "Ana María");
    assert.ok(renamed.ok && renamed.courier.name === "Ana María");
  });

  it("no deja crear dos repartidores con el mismo nombre, sin importar mayúsculas, tildes ni espacios", async () => {
    const { db } = createDemoDb();
    assert.ok((await createCourier(db, fakeAuth(), { name: "Ana María" })).ok);
    for (const dup of ["ana maria", "ANA MARÍA", "AnaMaría", " ana  maría "]) {
      const res = await createCourier(db, fakeAuth(), { name: dup });
      assert.ok(!res.ok && res.status === 409 && /nombre/.test(res.error), dup);
    }
  });

  it("no deja renombrar a un nombre ya usado por otro, pero sí cambiar el suyo de mayúsculas", async () => {
    const { db } = createDemoDb();
    const auth = fakeAuth();
    const ana = await createCourier(db, auth, { name: "Ana" });
    const beto = await createCourier(db, auth, { name: "Beto" });
    assert.ok(ana.ok && beto.ok);
    const clash = await renameCourier(db, auth, beto.courier.userId, "ANA");
    assert.ok(!clash.ok && clash.status === 409);
    assert.ok((await renameCourier(db, fakeAuth(), ana.courier.userId, "ANA")).ok);
  });

  it("renombrar deja usuario y ficha iguales y mueve los pedidos en curso, no los entregados", async () => {
    const { db, store } = createDemoDb();
    const names = new Map<string, string>();
    const ana = await createCourier(db, fakeAuth(names), { name: "Ana" });
    assert.ok(ana.ok);
    const [ruta, entregado] = store.orders.slice(0, 2);
    Object.assign(ruta, { courier_name: "Ana", courier_user_id: ana.courier.userId, status: "En Camino" });
    Object.assign(entregado, { courier_name: "Ana", courier_user_id: ana.courier.userId, status: "Finalizados" });
    const res = await renameCourier(db, fakeAuth(names), ana.courier.userId, "Anita");
    assert.ok(res.ok);
    assert.equal(names.get(ana.courier.userId), "Anita");
    assert.equal(store.couriers.find((c) => c.user_id === ana.courier.userId)?.name, "Anita");
    assert.equal(ruta.courier_name, "Anita");
    assert.equal(entregado.courier_name, "Ana");
  });

  it("si falla el cambio del usuario, la ficha y los pedidos quedan como estaban", async () => {
    const { db, store } = createDemoDb();
    const ana = await createCourier(db, fakeAuth(), { name: "Ana" });
    assert.ok(ana.ok);
    Object.assign(store.orders[0], { courier_name: "Ana", courier_user_id: ana.courier.userId, status: "En Camino" });
    const res = await renameCourier(db, fakeAuth(new Map(), true), ana.courier.userId, "Anita");
    assert.ok(!res.ok && res.status === 502);
    assert.equal(store.couriers.find((c) => c.user_id === ana.courier.userId)?.name, "Ana");
    assert.equal(store.orders[0].courier_name, "Ana");
  });
});

describe("permiso de admin", () => {
  const route = (p: string) => readFileSync(new URL(`../src/app/api/admin/couriers/${p}`, import.meta.url), "utf8");

  it("la ruta que muestra el PIN exige admin antes de descifrar y no se cachea", () => {
    const src = route("[id]/pin/route.ts");
    const guard = src.indexOf("await guardCourierPinReveal(req");
    assert.ok(guard > 0, "falta guardCourierPinReveal");
    assert.ok(guard < src.indexOf("revealCourierPin(createAdminClient()"), "la guarda tiene que ir primero");
    assert.match(src, /if \("error" in guard\) return guard\.error;/);
    assert.match(src, /courier\.pin_reveal/);
    assert.doesNotMatch(src.slice(src.indexOf("detail:"), src.indexOf("detail:") + 80), /name|pin:/i);
    assert.match(src, /no-store/);
    assert.doesNotMatch(src, /export async function (POST|PATCH|PUT|DELETE)/);
  });

  it("editar y resetear también pasan por guardAdmin", () => {
    const src = route("[id]/route.ts");
    assert.ok(src.indexOf("await guardAdminUser(req") < src.indexOf("renameCourier(db"));
  });
});
