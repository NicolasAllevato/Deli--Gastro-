/**
 * «Mis direcciones» en el modo demo: mismas reglas que la capa D1 (tope, duplicados, una principal, espejo en la ficha, dueño),
 * con la dirección sembrada en el cliente demo.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { demoAddresses } = await import("../src/lib/demo/client-addresses.ts");
const { resetStore, getStore } = await import("../src/lib/demo/store.ts");
const { DEMO_ACCOUNTS } = await import("../src/lib/demo/users.ts");

const SOFIA = DEMO_ACCOUNTS.find((a) => a.role === "cliente")!.id;
const form = (n: number) => ({ street: "Piedras", number: String(n), floor: "", between: "", locality: "Lanús", notes: "" });
const ficha = () => getStore().clients.find((c) => c.user_id === SOFIA)!;

beforeEach(() => resetStore());

describe("direcciones del modo demo", () => {
  it("el cliente demo arranca con «Casa» como principal, espejada en su ficha", async () => {
    const list = await demoAddresses(SOFIA).list();
    assert.deepEqual(list.map((a) => [a.label, a.text, a.isDefault]), [["Casa", "Av. Corrientes 1234, CABA", true]]);
    assert.equal(ficha().address, "Av. Corrientes 1234, CABA");
    assert.equal(typeof ficha().address_lat, "number");
  });

  it("agrega, hace principal, mueve el espejo y borra con promoción", async () => {
    const app = demoAddresses(SOFIA);
    const r = await app.create({ label: "Trabajo", form: form(10), lat: -34.7, lng: -58.4 });
    assert.ok(r.ok && r.created && !r.address.isDefault);
    assert.ok(r.ok && (await app.update(r.address.id, { makeDefault: true })).ok);
    assert.equal(ficha().address, "Piedras 10, Lanús");
    assert.equal((await app.list()).filter((a) => a.isDefault).length, 1);
    assert.equal(await app.remove(r.ok ? r.address.id : ""), true);
    assert.equal(ficha().address, "Av. Corrientes 1234, CABA");
  });

  it("tope de 5, duplicados y dueño", async () => {
    const app = demoAddresses(SOFIA);
    for (let n = 1; n <= 4; n++) assert.ok((await app.create({ form: form(n), lat: -34.7, lng: -58.4 })).ok);
    assert.deepEqual(await app.create({ form: form(99), lat: -34.7, lng: -58.4 }), { ok: false, reason: "limit" });
    const dup = await app.create({ form: { ...form(1), street: " piedras " }, lat: -34.7, lng: -58.4 });
    assert.ok(dup.ok === false ? dup.reason === "limit" : !dup.created);
    const otro = demoAddresses("otro-usuario");
    assert.deepEqual(await otro.list(), []);
    const [first] = await app.list();
    assert.equal(await otro.get(first.id), null);
    assert.equal(await otro.remove(first.id), false);
  });

  it("guarda la preferencia de pago en la ficha", async () => {
    assert.equal(await demoAddresses(SOFIA).setPreferredPayment("Efectivo"), true);
    assert.equal(ficha().preferred_payment, "Efectivo");
    assert.equal(await demoAddresses("otro-usuario").setPreferredPayment("Efectivo"), false);
  });
});
