/** Resolución determinista del pedido del sitio: líneas, opciones y dudas, sin modelo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSiteOrder } from "../workers/whatsapp-bot/src/orders/site-order.ts";
import { applyPicks, buildPlan, choiceNotes, pendingDoubts, planItems, skippedNames, type ResolveContext } from "../workers/whatsapp-bot/src/orders/site-resolve.ts";
import { fixtureCatalog, fixtureGroups, fixtureLinks, fixtureMenu, groupOptionId, productId, REAL_MESSAGE } from "./helpers/site-fixture.ts";

const ctx = (over: Partial<ResolveContext> = {}, without: string[] = []): ResolveContext => ({ menu: fixtureMenu(without), groups: fixtureGroups(), links: fixtureLinks(), catalog: fixtureCatalog(), ...over });

const wrap = (...lines: string[]): string => ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", ...lines, "", "Entrega: Retiro en el local", "Pago: Efectivo", "Nombre: Ana"].join("\n");
const planOf = (text: string, c: ResolveContext = ctx()) => buildPlan(parseSiteOrder(text)!, c);
const BOMBAZO = "Bombazo Al Angulo (Gde Muzza + 6 Empa + Bebida)";
const opt = (group: string, name: string, promo: number) => groupOptionId(group, name, promo);

describe("el mensaje real de producción", () => {
  const plan = planOf(REAL_MESSAGE);

  it("la promo se resuelve por su vínculo y sus gustos van como opciones, no como productos aparte", () => {
    const promo = planItems(plan).find((i) => i.product_id === productId(BOMBAZO));
    assert.ok(promo);
    assert.deepEqual(promo.options, [
      { option_id: opt("Empanadas", "Carne Picada", 86), qty: 2 },
      { option_id: opt("Empanadas", "Carne picante", 86), qty: 2 },
      { option_id: opt("Empanadas", "Pollo", 86), qty: 1 },
      { option_id: opt("Empanadas", "Jamón y queso", 86), qty: 1 },
    ].sort((a, b) => a.option_id - b.option_id));
  });

  it("la Fainá clásica se resuelve sola y no queda ninguna Muzzarella suelta", () => {
    const ids = planItems(plan).map((i) => i.product_id);
    assert.ok(ids.includes(productId("Faina")));
    assert.ok(!ids.includes(productId("Grande de muzzarella")));
  });

  it("hay dos dudas: las bebidas incluidas de la promo y la Seven Up chica", () => {
    const doubts = pendingDoubts(plan);
    assert.deepEqual(doubts.map((d) => d.kind), ["options", "product"]);
    const [drinks, seven] = doubts;
    assert.equal(drinks.kind === "options" && drinks.included, true);
    assert.equal(drinks.kind === "options" && drinks.need, 2);
    assert.deepEqual(seven.kind === "product" && seven.options.map((o) => o.name), ["Seven Up Chica", "Seven Up Zero Chica"]);
  });

  it("al responder las dos dudas queda todo resuelto con ids del servidor", () => {
    const [drinks, seven] = pendingDoubts(plan);
    const a = applyPicks(plan, drinks, [{ index: 2, qty: 1 }, { index: 4, qty: 1 }]);
    assert.equal(pendingDoubts(a).length, 1);
    const b = applyPicks(a, pendingDoubts(a)[0]!, [{ index: 0, qty: 1 }]);
    assert.deepEqual(pendingDoubts(b), []);
    const items = planItems(b);
    assert.ok(items.some((i) => i.product_id === productId("Seven Up Chica") && i.qty === 1));
    const promo = items.find((i) => i.product_id === productId(BOMBAZO))!;
    assert.equal(promo.options!.reduce((n, o) => n + o.qty, 0), 8);
    void seven;
  });
});

describe("pizzas, gaseosas y agua", () => {
  it("«Muzzarella» sin variante y «Entera» son la grande; «Porción» es la porción", () => {
    const grande = planItems(planOf(wrap("• 1 x Muzzarella — $25.000"))).map((i) => i.product_id);
    const entera = planItems(planOf(wrap("• 1 x Muzzarella (Entera) — $25.000"))).map((i) => i.product_id);
    const porcion = planItems(planOf(wrap("• 2 x Muzzarella (Porción) — $7.200"))).map((i) => i.product_id);
    assert.deepEqual(grande, [productId("Grande de muzzarella")]);
    assert.deepEqual(entera, [productId("Grande de muzzarella")]);
    assert.deepEqual(porcion, [productId("Porcion Muzzarella")]);
  });

  it("gaseosa chica línea Pepsi pregunta Pepsi o Pepsi Black; la de 1,75 igual", () => {
    const chica = pendingDoubts(planOf(wrap("• 1 x Gaseosa chica, línea Pepsi — $4.000")));
    assert.deepEqual(chica[0]?.kind === "product" && chica[0].options.map((o) => o.name).sort(), ["Pepsi Black Chica", "Pepsi Chica"]);
    const grande = pendingDoubts(planOf(wrap("• 1 x Gaseosa línea Pepsi (1,75 litros) — $9.500")));
    assert.deepEqual(grande[0]?.kind === "product" && grande[0].options.map((o) => o.name).sort(), ["Pepsi Black Grande", "Pepsi Grande"]);
  });

  it("agua con/sin gas es una duda entre las dos aguas", () => {
    const doubts = pendingDoubts(planOf(wrap("• 1 x Agua con/sin gas — $4.000")));
    assert.deepEqual(doubts[0]?.kind === "product" && doubts[0].options.map((o) => o.name).sort(), ["Agua con gas", "Agua sin gas"]);
  });

  it("si de un vínculo queda un solo producto activo, no hay duda", () => {
    const plan = planOf(wrap("• 1 x Gaseosa chica, línea Seven Up — $4.000"), ctx({}, ["Seven Up Zero Chica"]));
    assert.deepEqual(pendingDoubts(plan), []);
    assert.deepEqual(planItems(plan).map((i) => i.product_id), [productId("Seven Up Chica")]);
  });

  it("2 gaseosas con duda se pueden repartir entre las dos opciones", () => {
    const plan = planOf(wrap("• 2 x Gaseosa chica, línea Pepsi — $8.000"));
    const [d] = pendingDoubts(plan);
    assert.equal(d.kind === "product" && d.need, 2);
    const done = applyPicks(plan, d, [{ index: 0, qty: 1 }, { index: 1, qty: 1 }]);
    assert.deepEqual(pendingDoubts(done), []);
    assert.deepEqual(planItems(done).map((i) => i.qty), [1, 1]);
  });
});

describe("productos que el sitio vende y la app no", () => {
  it("sin vínculo se dice por su nombre y se puede seguir con el resto", () => {
    for (const name of ["Café pocillo cortado", "Café jarrito cortado", "Medialuna de grasa"]) {
      const plan = planOf(wrap(`• 1 x ${name} — $3.700`, "• 1 x Fainá clásica — $2.000"));
      const [d] = pendingDoubts(plan);
      assert.equal(d.kind === "missing" && d.name, name);
      const seguir = applyPicks(plan, d, "yes");
      assert.deepEqual(pendingDoubts(seguir), []);
      assert.deepEqual(skippedNames(seguir), [name]);
      assert.deepEqual(planItems(seguir).map((i) => i.product_id), [productId("Faina")]);
      assert.equal(applyPicks(plan, d, "no").cancelled, true);
    }
  });
});

describe("promos: gustos y bebidas incluidas", () => {
  it("equivalencias de gustos del sitio: carne suave = Carne Picada, cebolla y queso = Queso y Cebolla", () => {
    const plan = planOf(wrap("• 1 x Promo La Rabona — $36.000", "   - Empanadas: 4 Carne suave, 4 Cebolla y queso, 2 Humita, 2 Verdura"));
    const promo = planItems(plan).find((i) => i.product_id === productId("La Rabona (Doc Empanadas + Gaseosa) LUNES"))!;
    assert.deepEqual(promo.options!.map((o) => [o.option_id, o.qty]), [
      [opt("Empanadas", "Carne Picada", 92), 4],
      [opt("Empanadas", "Queso y Cebolla", 92), 4],
      [opt("Empanadas", "Humita", 92), 2],
      [opt("Empanadas", "Verdura", 92), 2],
    ].sort((a, b) => a[0]! - b[0]!));
  });

  it("«Docena de empanadas» no es un sabor: si llega dentro de una promo es una duda por los gustos", () => {
    const plan = planOf(wrap("• 1 x Promo La Rabona — $36.000", "   - Empanadas: 1 Docena de empanadas"));
    const d = pendingDoubts(plan).find((x) => x.kind === "options" && x.title.startsWith("Empanadas"))!;
    assert.equal(d.kind === "options" && d.docena, true);
    assert.equal(d.kind === "options" && d.need, 12);
    assert.ok(!planItems(plan).some((i) => i.options?.some((o) => o.option_id === 0)));
  });

  it("gustos que faltan: pregunta solo por los que faltan", () => {
    const plan = planOf(wrap("• 1 x Promo La Rabona — $36.000", "   - Empanadas: 8 Carne suave"));
    const gustos = pendingDoubts(plan).find((d) => d.kind === "options" && d.title.startsWith("Empanadas"));
    assert.equal(gustos?.kind === "options" && gustos.need, 4);
    assert.equal(gustos?.kind === "options" && gustos.docena, false);
  });

  it("las bebidas incluidas que el sitio no pregunta son duda obligatoria y se aclara que son sin cargo", () => {
    const plan = planOf(wrap("• 1 x Promo Bombazo al ángulo — $39.000", "   - 1 Muzzarella", "   - Empanadas: 6 Pollo"));
    const [d] = pendingDoubts(plan);
    assert.equal(d.kind === "options" && d.included, true);
    assert.equal(d.kind === "options" && d.title.toLowerCase().includes("bebida"), true);
  });

  it("promo con cantidad 2: las opciones van por unidad; si no se reparten parejo, es duda de reparto", () => {
    const even = planOf(wrap("• 2 x Promo Bombazo al ángulo — $78.000", "   - 2 Muzzarella", "   - Empanadas: 6 Pollo, 6 Humita"));
    const promo = planItems(even).find((i) => i.product_id === productId(BOMBAZO))!;
    assert.equal(promo.qty, 2);
    assert.deepEqual(promo.options!.map((o) => o.qty).sort(), [3, 3]);
    const odd = planOf(wrap("• 2 x Promo Bombazo al ángulo — $78.000", "   - Empanadas: 5 Pollo, 7 Humita"));
    assert.ok(pendingDoubts(odd).some((d) => d.kind === "split"));
  });

  it("los componentes de una promo nunca se cotizan como productos aparte", () => {
    const plan = planOf(wrap("• 1 x Promo Bombazo al ángulo — $39.000", "   - 1 Muzzarella", "   - Empanadas: 6 Pollo"));
    assert.deepEqual(planItems(plan).map((i) => i.product_id), [productId(BOMBAZO)]);
  });

  it("cada una de las 11 promos publicadas se resuelve con el producto que tiene vinculado", () => {
    const catalog = fixtureCatalog();
    assert.equal(catalog.promos.length, 11);
    for (const promo of catalog.promos) {
      const plan = planOf(wrap(`• 1 x Promo ${promo.name} — $1.000`));
      const link = fixtureLinks().find((l) => l.kind === "promotion" && l.site_id === promo.id);
      assert.ok(link, promo.name);
      assert.deepEqual(planItems(plan).map((i) => i.product_id), [link.app_product_id], promo.name);
    }
  });

  it("las pizzas de la XXL que la app no registra quedan en una nota; las bebidas van contra el grupo «bebidas promo» de Fudo", () => {
    const text = (drinks: string[]) => wrap("• 1 x Promo La Gambeta XXL — $66.000", "   - 3 Pizza de cancha, 3 Napolitana, 3 Muzzarella, 3 Jamón y morrón, 3 Provolone, 3 Calabresa", ...drinks);
    assert.match(choiceNotes(planOf(text([]))), /La Gambeta XXL.*3 Napolitana/);
    const [ask] = pendingDoubts(planOf(text([])));
    assert.equal(ask?.kind === "options" && ask.included, true);
    const chosen = planOf(text(["   - Bebidas: 1 Pepsi (Lata), 1 Seven Up"]));
    assert.deepEqual(pendingDoubts(chosen), []);
    assert.deepEqual(planItems(chosen)[0]!.options!.map((o) => o.qty), [1, 1]);
  });
});

describe("bebidas ya elegidas en el sitio (campo choices de la promo)", () => {
  const promo = (drinks: string): string => wrap("• 1 x Promo Bombazo al ángulo — $39.000", "   - 1 Muzzarella", "   - Empanadas: 6 Pollo", `   - Bebidas: ${drinks}`);

  it("«1 Pepsi (Lata), 1 Seven Up» se resuelve contra las opciones del grupo, sin preguntar", () => {
    const plan = planOf(promo("1 Pepsi (Lata), 1 Seven Up"));
    assert.deepEqual(pendingDoubts(plan), []);
    const options = planItems(plan)[0]!.options!;
    assert.ok(options.some((o) => o.option_id === opt("Bebidas", "Pepsi (Lata)", 86) && o.qty === 1));
    assert.ok(options.some((o) => o.option_id === opt("Bebidas", "Seven Up ($0)", 86) && o.qty === 1));
  });

  it("«Seven Up» dentro de la promo no se confunde con el producto Seven Up de la carta", () => {
    const ids = planItems(planOf(promo("2 Seven Up"))).map((i) => i.product_id);
    assert.deepEqual(ids, [productId(BOMBAZO)]);
  });

  it("con la cantidad incompleta pregunta solo lo que falta", () => {
    const [d] = pendingDoubts(planOf(promo("1 Pepsi (Lata)")));
    assert.equal(d?.kind === "options" && d.need, 1);
  });

  it("una opción que ya no existe no se reemplaza a dedo: se pregunta lo que falta", () => {
    const plan = planOf(promo("1 Fanta, 1 Seven Up"));
    const [d] = pendingDoubts(plan);
    assert.equal(d?.kind === "options" && d.need, 1);
    assert.ok(!planItems(plan)[0]!.options!.some((o) => o.option_id === opt("Bebidas", "Pepsi (Lata)", 86)));
  });

  it("un mensaje viejo sin las bebidas sigue preguntando como antes", () => {
    const [d] = pendingDoubts(planOf(wrap("• 1 x Promo Bombazo al ángulo — $39.000", "   - 1 Muzzarella", "   - Empanadas: 6 Pollo")));
    assert.equal(d?.kind === "options" && d.included, true);
  });
});

describe("sin el catálogo del sitio: respaldo por nombres del menú", () => {
  const down = ctx({ catalog: null, links: [] });

  it("pizza entera, porción y fainá se resuelven por nombre", () => {
    const ids = planItems(planOf(wrap("• 1 x Muzzarella (Entera) — $25.000", "• 2 x Calabresa (Porción) — $9.600", "• 1 x Fainá clásica — $2.000"), down)).map((i) => i.product_id);
    assert.deepEqual(ids, [productId("Grande de muzzarella"), productId("Porcion Calabresa"), productId("Faina")]);
  });

  it("la gaseosa ambigua sigue siendo duda y la promo se encuentra por nombre", () => {
    const plan = planOf(REAL_MESSAGE, down);
    assert.ok(planItems(plan).some((i) => i.product_id === productId(BOMBAZO)));
    assert.equal(pendingDoubts(plan).filter((d) => d.kind === "product").length, 1);
  });

  it("un producto que no existe en el menú es «no disponible»", () => {
    const [d] = pendingDoubts(planOf(wrap("• 1 x Café pocillo cortado — $3.700"), down));
    assert.equal(d.kind, "missing");
  });
});
