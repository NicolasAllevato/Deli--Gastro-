import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { clampFeedback, REVIEW_ALREADY_CODE, REVIEW_MAX_FEEDBACK, resenaActions, saveOutcome } from "../src/lib/reviews/resena-flow.ts";

const MAPS = "https://maps.google.com/?cid=1";

describe("resenaActions", () => {
  it("ofrece las mismas opciones para 1 a 5 estrellas", () => {
    const base = resenaActions(1, MAPS);
    for (const r of [2, 3, 4, 5]) assert.deepEqual(resenaActions(r, MAPS), base);
    assert.equal(base.googleLabel, "Publicar en Google");
    assert.equal(base.localLabel, "Enviar solo al local");
    assert.equal(base.showComment, true);
  });

  it("sin link queda un único botón «Enviar reseña», también con 4 y 5", () => {
    for (const r of [1, 3, 4, 5]) {
      const a = resenaActions(r, null);
      assert.equal(a.googleLabel, null);
      assert.equal(a.localLabel, "Enviar reseña");
      assert.equal(a.showComment, true);
    }
  });

  it("sin puntaje no muestra comentario", () => {
    assert.equal(resenaActions(0, MAPS).showComment, false);
  });
});

describe("clampFeedback y saveOutcome", () => {
  it("respeta el máximo de la API", () => {
    assert.equal(clampFeedback("a".repeat(REVIEW_MAX_FEEDBACK + 50)).length, REVIEW_MAX_FEEDBACK);
  });

  it("ya reseñado cuenta como guardado; otros 409 y fallos permiten reintentar", () => {
    assert.equal(saveOutcome(200, { success: true }), "saved");
    assert.equal(saveOutcome(409, { code: REVIEW_ALREADY_CODE }), "already");
    assert.equal(saveOutcome(409, { error: "Sólo se pueden reseñar pedidos entregados." }), "error");
    assert.equal(saveOutcome(500, null), "error");
    assert.equal(saveOutcome(429, null), "error");
  });
});
