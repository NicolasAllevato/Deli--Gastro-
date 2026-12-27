/** Ajustes de lectura del pedido del sitio: direcciones con muletillas, respuestas con ordinales, avisos repetidos y links en la dirección. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "./helpers/site-world.ts";
import { fixtureCatalog } from "./helpers/site-fixture.ts";
import { QUOTE_MARKER, renderQuoteSummary } from "../workers/whatsapp-bot/src/orders/flow.ts";
import { SITE_FAILED, tidySiteAddress } from "../workers/whatsapp-bot/src/orders/site-flow.ts";
import { parseReply } from "../workers/whatsapp-bot/src/orders/site-reply.ts";
import type { Doubt } from "../workers/whatsapp-bot/src/orders/site-resolve.ts";
import { savedAddressQuestion } from "../workers/whatsapp-bot/src/bot/prompts.ts";
import { shortAddress as savedShortAddress } from "../workers/whatsapp-bot/src/repo/short-address.ts";

const order = (lines: string[], extra: { address?: string; delivery?: string; payment?: string } = {}): string =>
  ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", ...lines, "", `Entrega: ${extra.delivery ?? "Delivery"}`, ...(extra.delivery === "Retiro en el local" ? [] : [`Dirección: ${extra.address ?? "Thames 1234"}`]), `Pago: ${extra.payment ?? "Efectivo"}`, "Nombre: Ana"].join("\n");
const FAINA = "• 1 x Fainá clásica — $2.000";
const PICKUP = { delivery: "Retiro en el local" };

let n = 0;
function chat(intent?: string) {
  const w = createWorld({ catalog: fixtureCatalog() });
  const phone = `54911555577${String(10 + n++)}`;
  if (intent) w.allowModel(phone, intent);
  const sayBatch = async (...texts: string[]): Promise<string> => (await w.sayBatch(phone, texts)).replies.join("\n---\n");
  return { w, phone, say: (text: string) => sayBatch(text), sayBatch, takeover: () => w.takeover(phone) };
}

const addressOf = (reply: string): string => /^Dirección: (.*)$/m.exec(reply)?.[1] ?? "";

describe("dirección escrita con muletillas", () => {
  for (const text of ["el 9 de Julio 1200", "Thames 1234 esquina Gorriti", "Thames 1234 esq. Gorriti", "si, Thames 1234", "sí, Thames 1234", "dale, Thames 1234", "Perdón, Thames 1234", "Thames N° 1234", "Thames nro 1234", "Thames1234"]) {
    it(`cotiza: «${text}»`, async () => {
      const c = chat();
      await c.say(order([FAINA], { address: "Thames" }));
      const reply = await c.say(text);
      assert.ok(reply.startsWith(QUOTE_MARKER), reply);
      assert.doesNotMatch(reply, /También me escribiste/);
    });
  }
  it("la altura pegada queda separada", async () => {
    const c = chat();
    await c.say(order([FAINA], { address: "Thames" }));
    assert.match(addressOf(await c.say("Thames1234")), /^Thames 1234/);
  });
  for (const text of ["Thames 1234 3B", "Thames 1234 5°B"]) {
    it(`no se rompe: «${text}»`, async () => {
      const c = chat();
      await c.say(order([FAINA], { address: "Thames" }));
      assert.ok((await c.say(text)).startsWith(QUOTE_MARKER), text);
    });
  }
  it("«Calle 50 1234» se toma como dirección y va a cotizar", async () => {
    const c = chat();
    await c.say(order([FAINA], { address: "Thames" }));
    // El geocoder de prueba toma el 50 como altura y la cotización falla después: solo importa que no se vuelva a pedir.
    const reply = await c.say("Calle 50 1234");
    assert.ok(reply.startsWith(QUOTE_MARKER) || reply === SITE_FAILED, reply);
  });
  for (const text of ["llego en 30 minutos", "estoy en la esquina", "estoy en Thames 1234", "agregá 1 coca", "pago con 5000", "es para las 21", "con 2 cocas", "me cobran envio si pido 2 pizzas?", "dale, agregá 2 cocas", "si, 2 cocas"]) {
    it(`no es dirección: «${text}»`, async () => {
      const c = chat("pedido_datos");
      await c.say(order([FAINA], { address: "Thames" }));
      const reply = await c.say(text);
      assert.ok(!reply.startsWith(QUOTE_MARKER), reply);
      assert.equal(c.takeover(), false);
    });
  }
});

const options = (names: string[]) => names.map((name, i) => ({ id: i + 1, name }));
const doubt = (names: string[], need = 1): Doubt => ({ kind: "options", line: 0, name: "Gaseosa", need, included: false, options: options(names) }) as unknown as Doubt;

describe("ordinales y muletillas en las dudas", () => {
  const SODAS = doubt(["Seven Up", "Seven Up Zero", "Pepsi", "Fanta"]);
  const picked = (text: string, doubts: Doubt[] = [SODAS]): unknown => parseReply(text, doubts).answers[0]?.value ?? null;
  const pick = (index: number) => [{ index, qty: 1 }];

  for (const [text, index] of [["la primera", 0], ["el segundo", 1], ["la tercera", 2], ["la última", 3], ["la ultima", 3], ["ok la zero", 1], ["mejor la zero", 1], ["dale la zero", 1], ["ok, la zero", 1], ["la 1 nomas", 0], ["la 1 nomás", 0], ["dale la primera", 0]] as const) {
    it(`«${text}» elige`, () => assert.deepEqual(picked(text), pick(index)));
  }
  for (const text of ["ok", "dale", "mejor", "nomas", "pepsi y fanta", "la sexta"]) {
    it(`«${text}» no elige`, () => assert.equal(picked(text), null));
  }
  it("el nombre de una opción gana sobre el ordinal y la muletilla", () => {
    assert.deepEqual(picked("la primera", [doubt(["Muzza", "Primera Calidad"])]), pick(1));
    assert.deepEqual(picked("la mejor", [doubt(["Muzza", "La Mejor"])]), pick(1));
  });
  it("con dos dudas un ordinal solo no vale, con letra sí", () => {
    const two = [SODAS, doubt(["Carne", "Pollo"])];
    assert.equal(parseReply("la primera", two).answers.length, 0);
    assert.deepEqual(parseReply("B: la primera", two).answers.map((a) => a.value), [pick(0)]);
  });
  it("de punta a punta", async () => {
    const c = chat();
    await c.say(order(["• 1 x Gaseosa chica, línea Seven Up — $4.000"], PICKUP));
    assert.match(await c.say("la segunda"), /^Resumen de tu pedido/);
  });
  it("un ordinal después de otro tema repite la pregunta", async () => {
    const c = chat("consulta_menu");
    await c.say(order(["• 1 x Gaseosa chica, línea Seven Up — $4.000"], PICKUP));
    await c.say("tienen postre?");
    assert.ok(!(await c.say("la primera")).startsWith(QUOTE_MARKER));
  });
});

describe("aviso: repetir lo que ya dice el pedido no se avisa", () => {
  const notice = (reply: string): string | null => /También me escribiste: «([^»]*)»/.exec(reply)?.[1] ?? null;

  for (const [spec, text] of [
    [order([FAINA]), "pago en efectivo"],
    [order([FAINA]), "en efectivo"],
    [order([FAINA]), "pago con efectivo"],
    [order([FAINA]), "es para delivery"],
    [order([FAINA], PICKUP), "lo retiro en el local"],
  ] as const) {
    it(`sin aviso: «${text}»`, async () => {
      const c = chat();
      const summary = await c.sayBatch(spec, text);
      assert.ok(summary.startsWith(QUOTE_MARKER), summary);
      assert.equal(notice(summary), null);
    });
  }
  for (const text of ["pago con 5000", "pago con mercado pago", "pago en efectivo y sin sal", "es para retirar"]) {
    it(`con aviso: «${text}»`, async () => {
      const c = chat();
      const summary = await c.sayBatch(order([FAINA]), text);
      assert.ok(summary.startsWith(QUOTE_MARKER), summary);
      assert.equal(notice(summary), text);
    });
  }
});

describe("la dirección repetida no reenvía links ni formato", () => {
  const DIRTY = "Thames 1234 *piso* 2 http://evil.example/x www.evil.example ~ya~ `a` _b_";
  const CLEAN = /http|www\.|[*_~`]/;
  it("resumen: con y sin altura reconocida por el geocoder", () => {
    for (const resolved of ["1234, Thames, Palermo", "Thames *x* http://evil.example"]) {
      const summary = renderQuoteSummary({ lines: [{ name: "Fainá", qty: 1, price: 2000 }], subtotal: 2000, delivery_fee: 0, total: 2000, resolved_address: resolved }, DIRTY)!;
      assert.doesNotMatch(addressOf(summary), CLEAN);
      assert.match(addressOf(summary), /Thames/);
    }
  });
  it("tidySiteAddress", () => assert.doesNotMatch(tidySiteAddress(DIRTY)!, CLEAN));
  it("pregunta de la dirección guardada y perfil", () => {
    assert.doesNotMatch(savedAddressQuestion(DIRTY), CLEAN);
    assert.doesNotMatch(savedShortAddress(DIRTY), CLEAN);
  });
  it("de punta a punta", async () => {
    const c = chat("pedido_datos");
    await c.say(order([FAINA], { address: "Thames" }));
    const reply = await c.say("Thames 1234 piso 2 *ya* http://evil.example/x");
    assert.doesNotMatch(reply, /http|\*ya/, reply);
  });
});
