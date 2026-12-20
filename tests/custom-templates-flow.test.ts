import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { WhatsAppApiError } from "../src/lib/whatsapp/client.ts";
import { createCustomTemplate, resolvePromoTemplate, type CreateDeps } from "../src/lib/whatsapp/custom-templates-flow.ts";
import type { CustomTemplate } from "../src/lib/whatsapp/custom-templates.ts";

const draft: CustomTemplate = {
  name: "promo_martes",
  label: "Promo martes",
  category: "MARKETING",
  body: "¡Hola {{1}}! Los martes tenés 2x1 en pizzas grandes. Pedí por WhatsApp.",
  footer: "Respondé BAJA para no recibir más promociones.",
  purpose: "Promo",
};

function deps(over: Partial<CreateDeps> = {}) {
  const log = { meta: 0, inserts: 0 };
  const d: CreateDeps = {
    existsLocal: async () => false,
    metaNames: async () => [],
    createInMeta: async () => { log.meta++; return { status: "PENDING" }; },
    insertLocal: async () => { log.inserts++; },
    ...over,
  };
  return { d, log };
}

describe("createCustomTemplate", () => {
  it("crea en Meta y guarda en D1", async () => {
    const { d, log } = deps();
    const r = await createCustomTemplate(d, draft);
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, { name: "promo_martes", status: "PENDING" });
    assert.deepEqual(log, { meta: 1, inserts: 1 });
  });

  it("una plantilla inválida da 400 y no toca nada", async () => {
    const { d, log } = deps();
    const r = await createCustomTemplate(d, { ...draft, body: "Hola, escribí a bit.ly/x" });
    assert.equal(r.status, 400);
    assert.deepEqual(log, { meta: 0, inserts: 0 });
  });

  it("nombre repetido en D1: 409 sin llamar a Meta", async () => {
    const { d, log } = deps({ existsLocal: async () => true });
    assert.equal((await createCustomTemplate(d, draft)).status, 409);
    assert.deepEqual(log, { meta: 0, inserts: 0 });
  });

  it("nombre repetido en Meta: 409 sin crear ni guardar", async () => {
    const { d, log } = deps({ metaNames: async () => ["promo_martes"] });
    assert.equal((await createCustomTemplate(d, draft)).status, 409);
    assert.deepEqual(log, { meta: 0, inserts: 0 });
  });

  it("si Meta falla no inserta y devuelve un mensaje fijo sin el texto de Meta", async () => {
    const { d, log } = deps({ createInMeta: async () => { throw new WhatsAppApiError(400, "token EAAB123 inválido", 190); } });
    const r = await createCustomTemplate(d, draft);
    assert.equal(r.status, 502);
    assert.doesNotMatch(JSON.stringify(r.body), /EAAB123/);
    assert.equal(log.inserts, 0);
  });

  it("si el insert falla una vez lo reintenta y termina bien", async () => {
    let n = 0;
    const { d } = deps({ insertLocal: async () => { if (n++ === 0) throw new Error("db"); } });
    assert.equal((await createCustomTemplate(d, draft)).status, 201);
    assert.equal(n, 2);
  });

  it("si el insert falla dos veces avisa que se creó en Meta pero no se guardó", async () => {
    let n = 0;
    const { d } = deps({ insertLocal: async () => { n++; throw new Error("db"); } });
    const r = await createCustomTemplate(d, draft);
    assert.equal(r.status, 500);
    assert.match(String(r.body.error), /Se creó en Meta pero no se pudo guardar; creala de nuevo con otro nombre/);
    assert.equal(n, 2);
  });
});

describe("resolvePromoTemplate", () => {
  const find = (category: "UTILITY" | "MARKETING") => async (name: string) => (name === "promo_martes" ? { name, label: "Promo martes", category } : null);
  const approved = async () => "APPROVED";

  it("acepta una propia de marketing aprobada", async () => {
    const r = await resolvePromoTemplate({ findCustom: find("MARKETING"), metaStatus: approved }, "promo_martes");
    assert.deepEqual(r, { ok: true, templateName: "promo_martes", message: "Plantilla: Promo martes" });
  });

  it("inexistente: 400", async () => {
    const r = await resolvePromoTemplate({ findCustom: find("MARKETING"), metaStatus: approved }, "otra");
    assert.deepEqual({ ok: r.ok, status: !r.ok && r.status }, { ok: false, status: 400 });
  });

  it("no aprobada: 409", async () => {
    const r = await resolvePromoTemplate({ findCustom: find("MARKETING"), metaStatus: async () => "PENDING" }, "promo_martes");
    assert.deepEqual({ ok: r.ok, status: !r.ok && r.status }, { ok: false, status: 409 });
  });

  it("nombre de plantilla del sistema: 400, sin ni consultar la base", async () => {
    const r = await resolvePromoTemplate({ findCustom: async () => { throw new Error("no debería"); }, metaStatus: approved }, "confirmacion_pedido");
    assert.deepEqual({ ok: r.ok, status: !r.ok && r.status }, { ok: false, status: 400 });
  });

  it("UTILITY: 400", async () => {
    const r = await resolvePromoTemplate({ findCustom: find("UTILITY"), metaStatus: approved }, "promo_martes");
    assert.deepEqual({ ok: r.ok, status: !r.ok && r.status }, { ok: false, status: 400 });
  });
});
