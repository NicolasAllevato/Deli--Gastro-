import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_FOLDER_PHOTOS, folderHint, isHiddenPath, isPhotoFile, matchWithFolder, pickNotice, selectPhotos } from "../src/lib/catalog/photo-folder.ts";
import { rowStatus } from "../src/lib/catalog/photo-match.ts";

const file = (name: string, type = "image/jpeg", webkitRelativePath = "") => ({ name, type, webkitRelativePath });
const products = [
  { id: "1", name: "Pizza Margarita", categoryName: "Pizzas" },
  { id: "2", name: "Empanadas de carne", categoryName: "Empanadas" },
];

describe("filtrado de carpeta", () => {
  it("descarta ocultos y lo que no es JPG/PNG/WEBP", () => {
    const out = selectPhotos([file("a.jpg"), file(".DS_Store", ""), file("._b.jpg"), file("c.pdf", "application/pdf"), file("d.png", "image/png"), file("e.gif", "image/gif"), file("f.webp", "image/webp", "Fotos/.oculta/f.webp")], 200);
    assert.deepEqual(out.accepted.map((f) => f.name), ["a.jpg", "d.png"]);
    assert.equal(out.ignored, 5);
    assert.equal(out.overLimit, 0);
  });

  it("sin tipo del navegador decide por la extensión", () => {
    assert.equal(isPhotoFile(file("x.JPEG", "")), true);
    assert.equal(isPhotoFile(file("x.txt", "")), false);
    assert.equal(isHiddenPath("__MACOSX/Fotos/a.jpg"), true);
  });

  it("aplica el tope de 200 por tanda y cuenta las que quedan afuera", () => {
    const many = Array.from({ length: 230 }, (_, i) => file(`f${i}.jpg`));
    const out = selectPhotos(many, MAX_FOLDER_PHOTOS);
    assert.equal(out.accepted.length, 200);
    assert.equal(out.overLimit, 30);
    assert.equal(selectPhotos(many.slice(0, 10), 4).overLimit, 6);
    assert.equal(selectPhotos(many.slice(0, 10), 0).accepted.length, 0);
  });

  it("el aviso dice cuántas se ignoraron y cuántas quedaron afuera", () => {
    assert.match(pickNotice({ ignored: 3, overLimit: 0 })!, /3 archivos/);
    assert.match(pickNotice({ ignored: 0, overLimit: 30 })!, /30 fotos quedaron afuera/);
    assert.equal(pickNotice({ ignored: 0, overLimit: 0 }), null);
  });
});

describe("pista de la subcarpeta", () => {
  it("usa la carpeta que contiene la foto, solo si hay subcarpeta", () => {
    assert.equal(folderHint("Fotos/Pizza Margarita/IMG_1.jpg"), "Pizza Margarita");
    assert.equal(folderHint("Fotos/IMG_1.jpg"), "");
    assert.equal(folderHint(undefined), "");
  });

  it("el nombre del archivo manda; la carpeta completa lo que falta y siempre como sugerida", () => {
    assert.equal(matchWithFolder("pizza margarita.jpg", "F/Empanadas de carne/x.jpg", products).productId, "1");
    const viaFolder = matchWithFolder("IMG_1.jpg", "Fotos/Pizza Margarita/IMG_1.jpg", products);
    assert.equal(viaFolder.productId, "1");
    assert.equal(viaFolder.kind, "sugerida");
    assert.equal(rowStatus({ productId: "1", match: viaFolder.kind, manual: false }, new Set()), "sugerida");
    assert.equal(matchWithFolder("IMG_1.jpg", "Fotos/Otra/IMG_1.jpg", products).productId, null);
  });
});
