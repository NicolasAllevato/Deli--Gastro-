import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createModalStack } from "../src/lib/modal-stack.ts";

describe("createModalStack", () => {
  it("solo el último modal abierto es el de arriba", () => {
    const s = createModalStack();
    s.push("a");
    s.push("b");
    assert.equal(s.isTop("a"), false);
    assert.equal(s.isTop("b"), true);
    assert.equal(s.size(), 2);
  });
  it("al cerrar el de arriba, el anterior vuelve a ser el de arriba y sigue contando", () => {
    const s = createModalStack();
    s.push("a");
    s.push("b");
    s.remove("b");
    assert.equal(s.isTop("a"), true);
    assert.equal(s.size(), 1);
  });
  it("cerrar uno de abajo no cambia el de arriba", () => {
    const s = createModalStack();
    s.push("a");
    s.push("b");
    s.remove("a");
    assert.equal(s.isTop("b"), true);
  });
  it("push repetido no duplica y remove de uno inexistente es inocuo", () => {
    const s = createModalStack();
    s.push("a");
    s.push("a");
    s.remove("zzz");
    assert.equal(s.size(), 1);
    s.remove("a");
    assert.equal(s.size(), 0);
    assert.equal(s.isTop("a"), false);
  });
});
