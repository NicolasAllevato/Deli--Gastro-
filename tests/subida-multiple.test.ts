import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendUploaded, droppedMessage, failuresMessage, planUploads, uploadInOrder } from "../src/lib/gambeta/subida-multiple.ts";

const f = (name: string) => ({ name });

describe("subida múltiple del sitio", () => {
  it("entran las que caben, en el orden elegido, y se cuentan las de más", () => {
    const plan = planUploads(["a", "b", "c", "d"], 10);
    assert.deepEqual(plan.accepted, ["a", "b"]);
    assert.equal(plan.dropped, 2);
    assert.equal(planUploads(["a"], 12).accepted.length, 0);
    assert.match(droppedMessage(2)!, /2 fotos quedaron afuera/);
    assert.equal(droppedMessage(0), null);
  });

  it("sube de a una, informa el avance y sigue si una falla", async () => {
    const progreso: string[] = [];
    const out = await uploadInOrder([f("1.jpg"), f("2.jpg"), f("3.jpg")], async (x) => {
      if (x.name === "2.jpg") throw new Error("se cortó");
      return `https://cdn/${x.name}`;
    }, (n, total) => progreso.push(`Subiendo ${n} de ${total}`));
    assert.deepEqual(progreso, ["Subiendo 1 de 3", "Subiendo 2 de 3", "Subiendo 3 de 3"]);
    assert.deepEqual(out.urls, ["https://cdn/1.jpg", "https://cdn/3.jpg"]);
    assert.deepEqual(out.failures.map((x) => [x.name, x.message]), [["2.jpg", "se cortó"]]);
    assert.equal(failuresMessage(out.failures), "No se pudo subir esta foto: 2.jpg.");
    assert.match(failuresMessage([f("a"), f("b")])!, /estas fotos: a, b/);
  });

  it("agrega todas juntas al final de la lista releída, sin repetir ni pasar de 12", () => {
    assert.deepEqual(appendUploaded(["x"], ["a", "b"]), { list: ["x", "a", "b"], left: 0 });
    assert.deepEqual(appendUploaded(["x", "a"], ["a", "b"]), { list: ["x", "a", "b"], left: 0 });
    const llena = Array.from({ length: 11 }, (_, i) => `u${i}`);
    assert.deepEqual(appendUploaded(llena, ["a", "b", "c"]), { list: [...llena, "a"], left: 2 });
  });
});
