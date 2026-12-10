/** Aviso de cierre del reclamo: plantilla por compensación, variables y envío por proveedor (Meta dentro/fuera de 24 h, OpenWA). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cierreReclamo, mensajeResolucion } from "../src/lib/reclamos/mensajes.ts";
import { enviarMensajeReclamo, plantillaInexistente, plantillaPendiente, FUERA_DE_VENTANA, type EnvioDeps, type MetaEnvio } from "../src/lib/reclamos/envio.ts";
import { TEMPLATES, paramCount, renderPreview, templateByName } from "../src/lib/whatsapp/templates.ts";

const NOW = new Date("2026-12-10T12:00:00Z");
const DENTRO = "2026-12-10T06:00:00Z";
const FUERA = "2026-12-08T06:00:00Z";
const OPENWA_CFG = { url: "http://owa", apiKey: "k", sessionId: "s" };

describe("plantillas de reclamo resuelto", () => {
  const nombres = ["reclamo_resuelto", "reclamo_resuelto_puntos", "reclamo_resuelto_saldo"];

  it("están en el catálogo: UTILITY, es_AR, ejemplos completos, sin variable al inicio ni al final, sin emojis ni saltos de línea", () => {
    for (const n of nombres) {
      const t = templateByName(n)!;
      assert.ok(t, n);
      assert.equal(t.category, "UTILITY");
      assert.equal(t.language, "es_AR");
      assert.equal(t.example.length, paramCount(t.body), n);
      assert.doesNotMatch(t.body, /^\{\{|\}\}\.?$/);
      assert.doesNotMatch(t.body, /\p{Extended_Pictographic}|\n/u);
    }
    assert.equal(new Set(TEMPLATES.map((t) => t.name)).size, TEMPLATES.length);
  });

  it("elige la plantilla y las variables según la compensación", () => {
    const ninguna = cierreReclamo(12, "Juan", "Te reenviamos la pizza", null);
    assert.deepEqual([ninguna.plantilla, ninguna.params], ["reclamo_resuelto", ["Juan", "12", "Te reenviamos la pizza"]]);
    const puntos = cierreReclamo(12, "Juan", "Te reenviamos la pizza", { tipo: "puntos", valor: 150 });
    assert.deepEqual([puntos.plantilla, puntos.params], ["reclamo_resuelto_puntos", ["Juan", "12", "Te reenviamos la pizza", "150"]]);
    const saldo = cierreReclamo(12, "Juan", "Te reenviamos la pizza", { tipo: "saldo", valor: 2000 });
    assert.deepEqual([saldo.plantilla, saldo.params], ["reclamo_resuelto_saldo", ["Juan", "12", "Te reenviamos la pizza", "2000"]]);
    // El descuento % viejo (sin convertir) va con la plantilla simple.
    assert.equal(cierreReclamo(12, "Juan", "ok", { tipo: "descuento", valor: 10 }).plantilla, "reclamo_resuelto");
  });

  it("el texto libre es idéntico a la plantilla renderizada y cierra el reclamo sin pedir respuesta", () => {
    for (const comp of [null, { tipo: "puntos", valor: 150 }, { tipo: "saldo", valor: 2000 }] as const) {
      const c = cierreReclamo(12, "Juan", "Te reenviamos la pizza", comp);
      assert.equal(c.texto, renderPreview(templateByName(c.plantilla)!, c.params));
      assert.equal(mensajeResolucion(12, "Te reenviamos la pizza", comp, false, "Juan"), c.texto);
      assert.match(c.texto, /Damos el reclamo por cerrado, no hace falta que respondas\. Si necesitás algo más, escribinos\.$/);
      assert.doesNotMatch(c.texto, /\{\{|\n/);
    }
    assert.match(cierreReclamo(1, "Ana", "x", { tipo: "puntos", valor: 5 }).texto, /Te sumamos 5 puntos a tu cuenta\./);
    assert.match(cierreReclamo(1, "Ana", "x", { tipo: "saldo", valor: 5 }).texto, /Te acreditamos \$5 de saldo a favor para tu próxima compra; se descuenta solo al pedir\./);
  });

  it("la solución se sanitiza: una línea, sin punto final repetido y con largo acotado; sin nombre dice «cliente»", () => {
    const c = cierreReclamo(3, "  ", "Te reenviamos\n\nla   pizza.\t", null);
    assert.deepEqual(c.params, ["cliente", "3", "Te reenviamos la pizza"]);
    assert.doesNotMatch(c.texto, /\.\./);
    const larga = cierreReclamo(3, "Ana", "a".repeat(2000), null);
    assert.ok(larga.params[2].length <= 300);
  });
});

describe("envío del aviso de cierre por proveedor", () => {
  const plantilla = { name: "reclamo_resuelto", params: ["Juan", "12", "ok"] };
  function mundo(opts: { provider?: "meta" | "openwa"; estado?: string | null; owaConfig?: boolean; metaConfig?: boolean } = {}) {
    const calls: string[] = [];
    const meta: MetaEnvio = {
      sendText: async (_to, body) => (calls.push(`meta:text:${body}`), "w-text"),
      sendTemplate: async (_to, name, lang, params) => (calls.push(`meta:template:${name}:${lang}:${params.join("|")}`), "w-tpl"),
      listTemplates: async () => (opts.estado === null ? [] : [{ name: "reclamo_resuelto", status: opts.estado ?? "APPROVED", language: "es_AR" }]),
    };
    const deps: EnvioDeps = {
      provider: opts.provider ?? "meta",
      openwa: opts.provider === "openwa" && opts.owaConfig !== false ? OPENWA_CFG : null,
      meta: opts.provider !== "openwa" && opts.metaConfig !== false ? meta : null,
      openwaClient: () => ({ sendText: async (_to, body) => (calls.push(`owa:text:${body}`), "w-owa") }),
      now: NOW,
    };
    return { deps, calls };
  }

  it("Meta dentro de las 24 h: texto libre", async () => {
    const w = mundo();
    assert.deepEqual(await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: DENTRO }, "hola", plantilla), { ok: true, wamid: "w-text", texto: "hola" });
    assert.deepEqual(w.calls, ["meta:text:hola"]);
  });

  it("Meta fuera de las 24 h: la plantilla aprobada con sus variables", async () => {
    const w = mundo();
    assert.deepEqual(await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: FUERA }, "hola", plantilla), { ok: true, wamid: "w-tpl", texto: "Hola Juan, sobre tu reclamo #12: ok. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos." });
    assert.deepEqual(w.calls, ["meta:template:reclamo_resuelto:es_AR:Juan|12|ok"]);
  });

  it("Meta fuera de las 24 h con la plantilla pendiente, rechazada o inexistente: error claro y no envía", async () => {
    for (const [estado, esperado] of [["PENDING", plantillaPendiente("reclamo_resuelto")], ["REJECTED", plantillaPendiente("reclamo_resuelto")], [null, plantillaInexistente("reclamo_resuelto")]] as const) {
      const w = mundo({ estado });
      const r = await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: FUERA }, "hola", plantilla);
      assert.deepEqual(r, { ok: false, status: 409, error: esperado });
      assert.match(plantillaPendiente("x"), /pendiente de aprobación en Meta/);
      assert.deepEqual(w.calls, []);
    }
  });

  it("Meta fuera de las 24 h sin plantilla (respuesta libre): 409 como siempre", async () => {
    const w = mundo();
    assert.deepEqual(await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: FUERA }, "hola"), { ok: false, status: 409, error: FUERA_DE_VENTANA });
    assert.deepEqual(await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: null }, "hola"), { ok: false, status: 409, error: FUERA_DE_VENTANA });
  });

  it("OpenWA manda el mismo texto aunque pasen más de 24 h, sin tocar Meta", async () => {
    const w = mundo({ provider: "openwa" });
    assert.deepEqual(await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: FUERA }, "hola", plantilla), { ok: true, wamid: "w-owa", texto: "hola" });
    assert.deepEqual(w.calls, ["owa:text:hola"]);
  });

  it("sin configuración del proveedor elegido no cae al otro", async () => {
    const owa = mundo({ provider: "openwa", owaConfig: false });
    assert.equal((await enviarMensajeReclamo(owa.deps, { phone: "549", lastInboundAt: DENTRO }, "hola")).ok, false);
    const meta = mundo({ metaConfig: false });
    const r = await enviarMensajeReclamo(meta.deps, { phone: "549", lastInboundAt: DENTRO }, "hola");
    assert.deepEqual([r.ok, !r.ok && r.status], [false, 400]);
    assert.deepEqual([...owa.calls, ...meta.calls], []);
  });

  it("un fallo del proveedor devuelve 502 sin filtrar el detalle de OpenWA", async () => {
    const w = mundo({ provider: "openwa" });
    w.deps.openwaClient = () => ({ sendText: async () => { throw new Error("boom http://owa/secret"); } });
    const r = await enviarMensajeReclamo(w.deps, { phone: "549", lastInboundAt: FUERA }, "hola");
    assert.equal(r.ok, false);
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  });
});

describe("solución: tope y nombre", () => {
  it("el schema de resolver corta en 280 caracteres (no llega a sanitizeParam)", async () => {
    const { reclamoAccionSchema, MAX_SOLUCION } = await import("../src/lib/data/reclamos.ts").then(async (m) => ({ ...m, ...(await import("../src/lib/reclamos/mensajes.ts")) }));
    assert.equal(MAX_SOLUCION, 280);
    assert.equal(reclamoAccionSchema.safeParse({ accion: "resolver", resolucion: "a".repeat(280) }).success, true);
    assert.equal(reclamoAccionSchema.safeParse({ accion: "resolver", resolucion: "a".repeat(281) }).success, false);
  });
});
