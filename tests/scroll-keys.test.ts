import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { allowedInField, fieldMode, keyAction, pickZone, targetPosition, type KeyLike } from "../src/lib/scroll-keys.ts";

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, ...extra });
const field = (tag: string, type = "", extra: Partial<{ editable: boolean; popup: boolean }> = {}) => fieldMode({ tag, type, editable: false, popup: false, ...extra });

describe("keyAction", () => {
  it("reconoce las teclas manejadas", () => {
    assert.deepEqual(keyAction(key("ArrowDown")), { axis: "y", kind: "line", dir: 1 });
    assert.deepEqual(keyAction(key("PageUp")), { axis: "y", kind: "page", dir: -1 });
    assert.deepEqual(keyAction(key("End")), { axis: "y", kind: "edge", dir: 1 });
    assert.deepEqual(keyAction(key("ArrowLeft")), { axis: "x", kind: "line", dir: -1 });
    assert.equal(keyAction(key("a")), null);
  });

  it("ignora modificadores, composición y eventos ya atendidos", () => {
    for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
      assert.equal(keyAction(key("ArrowDown", extra)), null, JSON.stringify(extra));
    }
  });
});

describe("campos", () => {
  it("textarea, select, editable y combobox se dejan en paz", () => {
    assert.equal(field("textarea"), "block");
    assert.equal(field("select"), "block");
    assert.equal(field("div", "", { editable: true }), "block");
    assert.equal(field("input", "text", { popup: true }), "block");
  });

  it("los inputs con flechas propias se bloquean", () => {
    for (const type of ["number", "range", "date", "time", "radio", "datetime-local", "month", "week", "color"]) assert.equal(field("input", type), "block", type);
  });

  it("en una línea de texto actúan arriba/abajo y páginas, pero no Home/End ni laterales", () => {
    for (const type of ["text", "search", "email", "tel", "password"]) {
      const mode = field("input", type);
      assert.equal(mode, "vertical");
      assert.equal(allowedInField(mode, keyAction(key("ArrowDown"))!), true);
      assert.equal(allowedInField(mode, keyAction(key("PageUp"))!), true);
      assert.equal(allowedInField(mode, keyAction(key("Home"))!), false);
      assert.equal(allowedInField(mode, keyAction(key("End"))!), false);
      assert.equal(allowedInField(mode, keyAction(key("ArrowLeft"))!), false);
    }
  });

  it("botones y casillas dejan pasar todo", () => {
    assert.equal(field("button"), "free");
    assert.equal(field("input", "checkbox"), "free");
  });
});

describe("posición y zonas", () => {
  const m = { pos: 100, size: 1000, view: 400 };

  it("línea, página y bordes quedan dentro del rango", () => {
    assert.equal(targetPosition({ axis: "y", kind: "line", dir: 1 }, m), 156);
    assert.equal(targetPosition({ axis: "y", kind: "line", dir: -1 }, { ...m, pos: 10 }), 0);
    assert.equal(targetPosition({ axis: "y", kind: "page", dir: 1 }, m), 450);
    assert.equal(targetPosition({ axis: "y", kind: "edge", dir: 1 }, m), 600);
    assert.equal(targetPosition({ axis: "y", kind: "edge", dir: -1 }, m), 0);
  });

  it("parte de la base si hay un desplazamiento suave en curso", () => {
    assert.equal(targetPosition({ axis: "y", kind: "line", dir: 1 }, m, 156), 212);
  });

  it("pasa a la zona de afuera cuando la de adentro llegó al borde", () => {
    const inner = { ref: "interna", metrics: { pos: 600, size: 1000, view: 400 } };
    const outer = { ref: "externa", metrics: { pos: 0, size: 3000, view: 800 } };
    const hit = pickZone([inner, outer], { axis: "y", kind: "line", dir: 1 });
    assert.equal(hit?.zone.ref, "externa");
    assert.equal(pickZone([inner, outer], { axis: "y", kind: "line", dir: -1 })?.zone.ref, "interna");
  });

  it("si ninguna zona se movería no devuelve nada (no se bloquea la tecla)", () => {
    const abajo = { ref: "z", metrics: { pos: 600, size: 1000, view: 400 } };
    assert.equal(pickZone([abajo], { axis: "y", kind: "edge", dir: 1 }), null);
    assert.equal(pickZone([], { axis: "y", kind: "line", dir: 1 }), null);
  });

  it("horizontal avanza de a 80 px", () => {
    assert.equal(targetPosition({ axis: "x", kind: "line", dir: 1 }, { pos: 0, size: 900, view: 300 }), 80);
  });
});
