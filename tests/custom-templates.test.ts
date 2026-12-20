import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toTemplateDef, validateCustomTemplate, type CustomTemplate } from "../src/lib/whatsapp/custom-templates.ts";
import { adminPreview, metaPayload, paramCount } from "../src/lib/whatsapp/templates.ts";

const ok: CustomTemplate = {
  name: "promo_martes",
  label: "Promo del martes",
  category: "MARKETING",
  body: "¡Hola {{1}}! Los martes tenés 2x1 en pizzas grandes. Pedí por WhatsApp o desde nuestra web.",
  footer: "Respondé BAJA para no recibir más promociones.",
  purpose: "Promo semanal",
};
const errorsOf = (change: Partial<CustomTemplate>) => validateCustomTemplate({ ...ok, ...change });

describe("validateCustomTemplate", () => {
  it("acepta una plantilla correcta", () => {
    assert.deepEqual(validateCustomTemplate(ok), []);
  });

  it("valida el nombre: formato y reservados", () => {
    assert.ok(errorsOf({ name: "Promo Martes" }).length > 0);
    assert.ok(errorsOf({ name: "" }).length > 0);
    assert.ok(errorsOf({ name: "a".repeat(61) }).length > 0);
    assert.match(errorsOf({ name: "promocion" })[0], /sistema/);
    assert.deepEqual(errorsOf({ name: "promo_1" }), []);
  });

  it("exige {{1}} y rechaza otras variables", () => {
    assert.match(errorsOf({ body: "Hola, tenemos 2x1 en pizzas todos los martes." })[0], /\{\{1\}\}/);
    assert.ok(errorsOf({ body: "¡Hola {{1}}! Tu código es {{2}}, usalo cuando quieras." }).some((e) => /única variable/.test(e)));
    assert.ok(errorsOf({ body: "¡Hola {{1}}! Mirá {{nombre}} en la carta de hoy." }).some((e) => /única variable/.test(e)));
  });

  it("no puede empezar ni terminar con variable", () => {
    assert.ok(errorsOf({ body: "{{1}} tenemos 2x1 en pizzas todos los martes." }).some((e) => /empezar ni terminar/.test(e)));
    assert.ok(errorsOf({ body: "Tenemos 2x1 en pizzas todos los martes para vos {{1}}" }).some((e) => /empezar ni terminar/.test(e)));
  });

  it("limita el largo y los saltos de línea en blanco", () => {
    assert.ok(errorsOf({ body: `¡Hola {{1}}! ${"a".repeat(1100)}` }).some((e) => /1024/.test(e)));
    assert.ok(errorsOf({ body: "¡Hola {{1}}!\n\n\nTenemos 2x1 en pizzas." }).some((e) => /línea en blanco/.test(e)));
    assert.deepEqual(errorsOf({ body: "¡Hola {{1}}!\n\nTenemos 2x1 en pizzas." }), []);
  });

  it("limita los emojis según la categoría", () => {
    const eleven = "🍕".repeat(11);
    assert.ok(errorsOf({ body: `¡Hola {{1}}! Hoy 2x1 en pizzas ${eleven}` }).some((e) => /emojis/.test(e)));
    const seven = "🍕".repeat(7);
    assert.deepEqual(errorsOf({ body: `¡Hola {{1}}! Hoy 2x1 en pizzas ${seven}` }), []);
    assert.ok(errorsOf({ category: "UTILITY", footer: null, body: `¡Hola {{1}}! Tu pedido salió ${seven}` }).some((e) => /emojis/.test(e)));
  });

  it("valida el pie", () => {
    assert.ok(errorsOf({ footer: "x".repeat(61) + " BAJA" }).some((e) => /60/.test(e)));
    assert.ok(errorsOf({ footer: "Escribí BAJA {{1}}" }).some((e) => /variables/.test(e)));
    assert.ok(errorsOf({ footer: "Línea uno\nBAJA" }).some((e) => /una sola línea/.test(e)));
    assert.ok(errorsOf({ footer: null }).some((e) => /BAJA/.test(e)));
    assert.deepEqual(errorsOf({ category: "UTILITY", footer: null, body: "¡Hola {{1}}! Tu pedido ya está en camino, llega pronto." }), []);
  });

  it("{{1}} tiene que aparecer exactamente una vez", () => {
    assert.ok(errorsOf({ body: "¡Hola {{1}}! Sí {{1}}, los martes hay 2x1 en pizzas." }).some((e) => /exactamente una vez/.test(e)));
  });

  it("rechaza links que no son de la-gambeta.com y acortadores", () => {
    const msg = /Solo se permiten links de la-gambeta\.com/;
    for (const link of ["https://ejemplo.com/promo", "http://la-gambeta.com.evil.xyz/x", "www.pizza.ar", "bit.ly/abc", "t.me/grupo", "wa.me/5491122223333", "pedi.link", "https://la-gambeta.commm.io"]) {
      assert.ok(errorsOf({ body: `¡Hola {{1}}! Mirá la promo en ${link} y pedí hoy.` }).some((e) => msg.test(e)), link);
    }
    assert.ok(errorsOf({ footer: "BAJA en ejemplo.net" }).some((e) => msg.test(e)));
  });

  it("acepta links de la-gambeta.com y sus subdominios", () => {
    for (const link of ["https://la-gambeta.com/registro", "https://pedidos.la-gambeta.com/registro.", "www.la-gambeta.com", "la-gambeta.com"]) {
      assert.deepEqual(errorsOf({ body: `¡Hola {{1}}! Pedí en ${link} y listo.` }), [], link);
    }
  });

  it("rechaza frases que piden datos de pago, claves o códigos", () => {
    const msg = /datos de pago, claves ni códigos/;
    for (const frase of ["Mandanos tu CONTRASEÑA", "pasanos tu clave", "tu CBU para el reintegro", "tu CVU", "tu alias bancario", "el código de verificación", "los datos de tu tarjeta", "tu cuenta fue suspendida"]) {
      assert.ok(errorsOf({ body: `¡Hola {{1}}! ${frase} para seguir.` }).some((e) => msg.test(e)), frase);
    }
    assert.deepEqual(errorsOf({}), []);
  });

  it("valida el título", () => {
    assert.ok(errorsOf({ label: "  " }).length > 0);
    assert.ok(errorsOf({ label: "x".repeat(61) }).length > 0);
  });
});

describe("toTemplateDef", () => {
  it("arma la definición con un ejemplo y se reutiliza en metaPayload y la vista previa", () => {
    const def = toTemplateDef(ok);
    assert.equal(paramCount(def.body), 1);
    assert.deepEqual(def.example, ["Juan"]);
    assert.match(adminPreview(def), /^¡Hola \[nombre del cliente\]!/);
    const payload = metaPayload(def);
    assert.equal(payload.category, "MARKETING");
    assert.equal(payload.language, "es_AR");
    assert.deepEqual(payload.components.map((c) => c.type), ["BODY", "FOOTER"]);
    assert.deepEqual(payload.components[0], { type: "BODY", text: ok.body, example: { body_text: [["Juan"]] } });
  });

  it("sin pie no agrega el componente", () => {
    const payload = metaPayload(toTemplateDef({ ...ok, category: "UTILITY", footer: null }));
    assert.deepEqual(payload.components.map((c) => c.type), ["BODY"]);
  });
});
