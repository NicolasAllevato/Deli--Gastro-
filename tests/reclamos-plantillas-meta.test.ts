import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cierreReclamo } from "../src/lib/reclamos/mensajes.ts";

describe("cierre de reclamo: textos idénticos a las plantillas aprobadas en Meta", () => {
  it("reclamo_resuelto_puntos no lleva la frase de disculpas", () => {
    const c = cierreReclamo(12, "Juan", "Te reenviamos la pizza", { tipo: "puntos", valor: 100 });
    assert.equal(c.plantilla, "reclamo_resuelto_puntos");
    assert.equal(c.texto, "Hola Juan, sobre tu reclamo #12: Te reenviamos la pizza. Te sumamos 100 puntos a tu cuenta. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.");
  });

  it("reclamo_resuelto_saldo no lleva la frase de disculpas", () => {
    const c = cierreReclamo(12, "Juan", "Te reenviamos la pizza", { tipo: "saldo", valor: 2500 });
    assert.equal(c.plantilla, "reclamo_resuelto_saldo");
    assert.equal(c.texto, "Hola Juan, sobre tu reclamo #12: Te reenviamos la pizza. Te acreditamos $2500 de saldo a favor para tu próxima compra; se descuenta solo al pedir. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.");
  });

  it("reclamo_resuelto (sin compensación) conserva la frase", () => {
    const c = cierreReclamo(12, "Juan", "ok", null);
    assert.equal(c.texto, "Hola Juan, sobre tu reclamo #12: ok. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.");
  });
});
