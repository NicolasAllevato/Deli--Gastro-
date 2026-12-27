/** Preguntas y respuestas de las dudas del pedido del sitio: plantilla fija y lectura por código. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSiteOrder } from "../workers/whatsapp-bot/src/orders/site-order.ts";
import { buildPlan, pendingDoubts, type Doubt } from "../workers/whatsapp-bot/src/orders/site-resolve.ts";
import { parseReply, renderDoubts, renderSimpler, SITE_ASK_MARKER, SITE_REPEAT_MARKER } from "../workers/whatsapp-bot/src/orders/site-reply.ts";
import { fixtureCatalog, fixtureGroups, fixtureLinks, fixtureMenu, REAL_MESSAGE } from "./helpers/site-fixture.ts";

const doubtsOf = (text: string): Doubt[] => pendingDoubts(buildPlan(parseSiteOrder(text)!, { menu: fixtureMenu(), groups: fixtureGroups(), links: fixtureLinks(), catalog: fixtureCatalog() }));
const wrap = (...lines: string[]): string => ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", ...lines, "", "Entrega: Retiro en el local", "Pago: Efectivo", "Nombre: Ana"].join("\n");
const SEVEN = wrap("• 1 x Gaseosa chica, línea Seven Up — $4.000");
const DRINKS = wrap("• 1 x Promo Bombazo al ángulo — $39.000", "   - 1 Muzzarella", "   - Empanadas: 6 Pollo");
const picks = (text: string, doubts: Doubt[]) => parseReply(text, doubts).answers.map((a) => a.value);

describe("plantilla de las dudas", () => {
  it("una duda: nombra el producto y numera las opciones", () => {
    const text = renderDoubts(doubtsOf(SEVEN));
    assert.ok(text.startsWith(SITE_ASK_MARKER));
    assert.match(text, /«Gaseosa chica, línea Seven Up»: 1\) Seven Up Chica 2\) Seven Up Zero Chica/);
  });

  it("el mensaje real: dos dudas en UN mensaje, con letras, y aclara que las bebidas están incluidas sin cargo", () => {
    const text = renderDoubts(doubtsOf(REAL_MESSAGE));
    assert.match(text, /^A\) Elegí 2 bebidas para «Promo Bombazo al ángulo» \(ya están incluidas en la promo, sin cargo\)/m);
    assert.match(text, /^B\) Para «Gaseosa chica, línea Seven Up»: 1\) Seven Up Chica 2\) Seven Up Zero Chica/m);
    assert.match(text, /5\) Seven Up 6\) Seven Free/);
    assert.ok(!text.includes("($0)"));
  });

  it("producto sin vínculo: lo dice por su nombre y pide SÍ o NO", () => {
    const text = renderDoubts(doubtsOf(wrap("• 1 x Café pocillo cortado — $3.700")));
    assert.match(text, /no tenemos «Café pocillo cortado»/i);
    assert.match(text, /SÍ o NO/);
  });

  it("la docena no es un gusto: se explica", () => {
    const text = renderDoubts(doubtsOf(wrap("• 1 x Promo La Rabona — $36.000", "   - Empanadas: 1 Docena de empanadas")));
    assert.match(text, /«Docena de empanadas» no es un gusto/);
  });

  it("la versión simple repite solo una duda", () => {
    const [first] = doubtsOf(REAL_MESSAGE);
    const text = renderSimpler(first!);
    assert.ok(text.startsWith(SITE_REPEAT_MARKER));
    assert.ok(!/^B\)/m.test(text));
  });

  it("con más de tres dudas, la primera tanda pregunta tres", () => {
    const many = wrap("• 1 x Gaseosa chica, línea Pepsi — $4.000", "• 1 x Gaseosa chica, línea Seven Up — $4.000", "• 1 x Agua con/sin gas — $4.000", "• 1 x Gaseosa línea Pepsi (1,75 litros) — $9.500");
    const text = renderDoubts(doubtsOf(many));
    assert.equal(text.split("\n").filter((l) => /^[A-F]\) /.test(l)).length, 3);
  });
});

describe("lectura de las respuestas", () => {
  const seven = doubtsOf(SEVEN);

  it("por número, por nombre y por «común»", () => {
    assert.deepEqual(picks("1", seven), [[{ index: 0, qty: 1 }]]);
    assert.deepEqual(picks("2", seven), [[{ index: 1, qty: 1 }]]);
    assert.deepEqual(picks("la 2", seven), [[{ index: 1, qty: 1 }]]);
    assert.deepEqual(picks("zero", seven), [[{ index: 1, qty: 1 }]]);
    assert.deepEqual(picks("Seven Up Zero porfa", seven), [[{ index: 1, qty: 1 }]]);
    assert.deepEqual(picks("común", seven), [[{ index: 0, qty: 1 }]]);
    assert.deepEqual(picks("la normal", seven), [[{ index: 0, qty: 1 }]]);
  });

  it("una respuesta que no tiene que ver no responde nada", () => {
    assert.deepEqual(picks("¿cuánto tarda?", seven), []);
    assert.deepEqual(picks("9", seven), []);
    assert.deepEqual(picks("hola buenas", seven), []);
  });

  it("dos unidades a elegir: números, nombres, mezcla y «las dos»", () => {
    const drinks = doubtsOf(DRINKS).filter((d) => d.kind === "options");
    assert.deepEqual(picks("3 y 5", drinks), [[{ index: 2, qty: 1 }, { index: 4, qty: 1 }]]);
    assert.deepEqual(picks("1 pepsi y 1 seven up", drinks), [[{ index: 2, qty: 1 }, { index: 4, qty: 1 }]]);
    assert.deepEqual(picks("las dos pepsi", drinks), [[{ index: 2, qty: 2 }]]);
    assert.deepEqual(picks("pepsi", drinks), [[{ index: 2, qty: 2 }]]);
    assert.deepEqual(picks("2 pepsi black", drinks), [[{ index: 3, qty: 2 }]]);
    assert.deepEqual(picks("la 3 y seven up", drinks), [[{ index: 2, qty: 1 }, { index: 4, qty: 1 }]]);
  });

  it("si la suma no da lo que se pide, no se toma", () => {
    const drinks = doubtsOf(DRINKS).filter((d) => d.kind === "options");
    assert.deepEqual(picks("1 pepsi", drinks), []);
    assert.deepEqual(picks("3 pepsi", drinks), []);
    assert.deepEqual(picks("1 seven", drinks), []);
  });

  it("producto sin vínculo: SÍ sigue y NO cancela", () => {
    const missing = doubtsOf(wrap("• 1 x Café pocillo cortado — $3.700"));
    assert.deepEqual(picks("sí, seguí", missing), ["yes"]);
    assert.deepEqual(picks("dale", missing), ["yes"]);
    assert.deepEqual(picks("no", missing), ["no"]);
    assert.deepEqual(picks("no, mejor cancelalo", missing), ["no"]);
    assert.deepEqual(picks("mmm", missing), []);
  });

  it("varias dudas: letra + número o nombre; sin letra y ambiguo no se toma", () => {
    const two = doubtsOf(REAL_MESSAGE);
    const r = parseReply("A 3 y 5, B 2", two);
    assert.deepEqual(r.answers.map((a) => a.value), [[{ index: 2, qty: 1 }, { index: 4, qty: 1 }], [{ index: 1, qty: 1 }]]);
    const byName = parseReply("pepsi black y seven up, la zero", two);
    assert.deepEqual(byName.answers.map((a) => a.value), [[{ index: 3, qty: 1 }, { index: 4, qty: 1 }], [{ index: 1, qty: 1 }]]);
    assert.deepEqual(parseReply("2", two).answers, []);
    const partial = parseReply("B 1", two);
    assert.equal(partial.answers.length, 1);
    assert.equal(partial.answers[0]!.doubt.kind, "product");
  });
});
