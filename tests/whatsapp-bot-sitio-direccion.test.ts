/** Direcciones tal como las escribe la gente en el carrito del sitio: el pedido no se puede caer por un piso suelto ni por una calle repetida. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "./helpers/site-world.ts";
import { fixtureCatalog } from "./helpers/site-fixture.ts";
import { QUOTE_MARKER } from "../workers/whatsapp-bot/src/orders/flow.ts";
import { SITE_FAILED, SITE_ZONE_MARKER } from "../workers/whatsapp-bot/src/orders/site-flow.ts";
import { splitAddressExtra } from "../src/lib/address-extra.ts";
import { chooseGeocodeMatch } from "../src/lib/geocode-match.ts";

const order = (address: string, lines = ["• 1 x Fainá clásica — $2.000"], total = "$2.000"): string =>
  ["Pedido web #9", "¡Hola La Gambeta! Quisiera pedir:", "", ...lines, "", `Total estimado: ${total}`, "", "Entrega: Delivery", `Dirección: ${address}`, "Pago: Efectivo", "Nombre: Cliente Prueba", "Aclaraciones: PRUEBA - NO COCINAR"].join("\n");

let n = 0;
function chat() {
  const w = createWorld({ catalog: fixtureCatalog() });
  const phone = `54911555577${String(10 + n++)}`;
  return { w, phone, say: async (text: string): Promise<string> => (await w.say(phone, text)).replies.join("\n---\n") };
}

describe("piso y depto sin la palabra «piso»", () => {
  for (const [text, street, extra] of [
    ["Piedras 1841, 8 A", "Piedras 1841", "8 A"],
    ["Piedras 1841, 8A", "Piedras 1841", "8A"],
    ["Piedras 1841, 8 A, Barracas", "Piedras 1841, Barracas", "8 A"],
    ["Piedras 1841 8 A", "Piedras 1841", "8 A"],
    ["Piedras 1841 8°A", "Piedras 1841", "8°A"],
    ["Piedras 1841, PB", "Piedras 1841", "PB"],
    ["Piedras 1841, PB B", "Piedras 1841", "PB B"],
    ["Piedras 1841, 8", "Piedras 1841", "8"],
    ["25 de Mayo 1234, 3 B", "25 de Mayo 1234", "3 B"],
  ] as const) {
    it(`«${text}»`, () => assert.deepEqual(splitAddressExtra(text), { street, extra }));
  }
  for (const text of ["Calle 8 1234", "25 de Mayo 1234", "9 de Julio 1200, Palermo", "1841, Piedras, Barracas", "Thames 1234 y Costa Rica"]) {
    it(`no toca «${text}»`, () => assert.deepEqual(splitAddressExtra(text), { street: text, extra: "" }));
  }
});

describe("misma calle y altura en otra localidad", () => {
  const near = { lat: -34.585, lng: -58.423 };
  const at = (km: number) => ({ label: "1841, Piedras, X", lat: near.lat - km / 111.19, lng: near.lng });
  it("con el alcance del reparto gana la única a la que llegamos", () => assert.deepEqual(chooseGeocodeMatch("Piedras 1841", [at(6.7), at(14.5)], near, 10), at(6.7)));
  it("dos adentro del alcance siguen siendo dudosas", () => assert.equal(chooseGeocodeMatch("Piedras 1841", [at(3), at(8)], near, 10), null));
  it("ninguna en el alcance: vale la única cercana, para poder decir que no llegamos", () => assert.deepEqual(chooseGeocodeMatch("Piedras 1841", [at(12)], near, 10), at(12)));
});

describe("pedido completo del sitio", () => {
  it("el pedido web #9 real (promo, items aparte y «8 A») llega al resumen y se confirma", async () => {
    const c = chat();
    const reply = await c.say(order("Piedras 1841, 8 A", [
      "• 1 x Fainá clásica — $2.000",
      "• 1 x Promo Bombazo al ángulo — $39.000",
      "   - 1 Muzzarella",
      "   - Empanadas: 1 Jamón y queso, 1 Carne Picada, 1 Verdura, 1 Pollo, 1 Queso y Cebolla, 1 Carne picante",
      "   - Bebidas: 1 Seven Free, 1 Pepsi Black (Lata)",
      "• 1 x Pizza de cancha (Entera) — $23.500",
    ], "$64.500"));
    assert.ok(reply.startsWith(QUOTE_MARKER), reply);
    assert.match(reply, /8 A/);
    await c.say("SÍ");
    const [created] = c.w.ordersOf(c.phone);
    assert.ok(created, "no se creó el pedido");
    assert.match(String(created.delivery_address), /8 A/);
    assert.equal(c.w.takeover(c.phone), false);
  });

  it("si no encuentra la dirección la pregunta, no deriva, y sigue con la corregida", async () => {
    const c = chat();
    const ask = await c.say(order("Inexistente 9999"));
    assert.ok(!ask.startsWith(SITE_FAILED), ask);
    assert.match(ask, /Inexistente 9999/);
    assert.ok(ask.includes(SITE_ZONE_MARKER), ask);
    assert.equal(c.w.takeover(c.phone), false);
    const quoted = await c.say("Thames 1234, Palermo");
    assert.ok(quoted.startsWith(QUOTE_MARKER), quoted);
    await c.say("SÍ");
    assert.equal(c.w.ordersOf(c.phone).length, 1);
  });

  it("dirección no encontrada y prefiere retirar", async () => {
    const c = chat();
    await c.say(order("Inexistente 9999"));
    const reply = await c.say("RETIRO");
    assert.ok(reply.startsWith(QUOTE_MARKER), reply);
    assert.match(reply, /[Rr]etir/);
  });

  it("una falla de verdad de la app sigue derivando a una persona", async () => {
    const c = chat();
    c.w.failures.set(c.phone, "always");
    assert.ok((await c.say(order("Thames 1234"))).startsWith(SITE_FAILED));
    assert.equal(c.w.takeover(c.phone), true);
  });
});
