/** Las 6 promos con el grupo «bebidas promo» de Fudo, de punta a punta y en el día que valen, con las bebidas elegidas en el sitio y sin elegir. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWorld, START } from "./helpers/site-world.ts";
import { fixtureCatalog, FIXTURE_PRODUCTS } from "./helpers/site-fixture.ts";

const DAY = 86_400_000;
/** fudo_id, nombre en el sitio, días desde el sábado de la simulación en que vale (0 = hoy, sin programación) y lo que muestra el sitio debajo. */
const PROMOS = [
  { fudo: 87, site: "La Gambeta XXL", plus: 0, parts: ["   - Pizzas: 3 Pizza de cancha, 3 Napolitana, 3 Muzzarella, 3 Jamón y morrón, 3 Provolone, 3 Calabresa"] },
  { fudo: 88, site: "Bailá ahora, bailá ahora…", plus: 0, parts: ["   - 1 Jamón y morrón", "   - 1 Muzzarella"] },
  { fudo: 90, site: "Barrilete cósmico", plus: 3, parts: ["   - 2 Muzzarella"] },
  { fudo: 91, site: "Doble diez", plus: 4, parts: ["   - 1 Cuatro quesos", "   - 1 Muzzarella"] },
  { fudo: 93, site: "La previa", plus: 5, parts: ["   - 1 Muzzarella"] },
  { fudo: 96, site: "Tercer tiempo", plus: 1, parts: ["   - 4 Fainá Gambeta", "   - 2 Muzzarella"] },
];

const message = (site: string, price: number, parts: string[]): string =>
  ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", `• 1 x Promo ${site} — $${price}`, ...parts, "", "Entrega: Retiro en el local", "Pago: Efectivo", "Nombre: Ana"].join("\n");

describe("promos con «bebidas promo»: de punta a punta", () => {
  for (const promo of PROMOS) {
    const app = FIXTURE_PRODUCTS.find((p) => p.fudo_id === promo.fudo)!;
    const price = app.price_cents / 100;
    for (const chosen of [false, true]) {
      it(`${promo.site}: bebidas ${chosen ? "elegidas en el sitio" : "sin elegir (las pregunta)"}`, async () => {
        const w = createWorld({ catalog: fixtureCatalog(), start: START + promo.plus * DAY });
        const phone = "5491155559900";
        const text = message(promo.site, price, chosen ? [...promo.parts, "   - Bebidas: 1 Pepsi (Lata), 1 Seven Up"] : promo.parts);
        let reply = (await w.say(phone, text)).replies.join("\n");
        if (!chosen) {
          assert.match(reply, /Elegí 2 bebidas para «Promo .*»\s*\(ya están incluidas en la promo, sin cargo\)/);
          reply = (await w.say(phone, "1 pepsi y 1 seven up")).replies.join("\n");
        }
        assert.match(reply, /^Resumen de tu pedido/);
        assert.match(reply, new RegExp(`Total: \\$${String(price).replace(/\B(?=(\d{3})+(?!\d))/g, "\\.")}`));
        await w.say(phone, "sí");
        const [order] = w.ordersOf(phone);
        assert.equal(order?.items[0]?.name, app.name);
        assert.equal(Number(order?.total_cents), app.price_cents);
        const drinks = (JSON.parse(order!.items[0]!.fudo_options ?? "[]") as { name: string; qty: number }[]).filter((o) => /Pepsi|Seven/.test(o.name));
        assert.deepEqual(drinks.map((o) => o.qty), [1, 1]);
        assert.equal(w.state.modelCalls, 0);
      });
    }
  }
});
