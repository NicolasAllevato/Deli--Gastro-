import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { duplicatedProducts, isUploadable, matchPhoto, normalizeName, rowStatus, type MatchProduct } from "../src/lib/catalog/photo-match.ts";

const ID_MUZ = "11111111-1111-4111-8111-111111111111";
const catalog: MatchProduct[] = [
  { id: ID_MUZ, name: "Muzzarella", categoryName: "Pizzas" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Grande de muzzarella", categoryName: "Pizzas" },
  { id: "33333333-3333-4333-8333-333333333333", name: "Flan", categoryName: "Postres" },
  { id: "44444444-4444-4444-8444-444444444444", name: "Coca Cola", categoryName: "Bebidas" },
  { id: "55555555-5555-4555-8555-555555555555", name: "Coca Cola Zero", categoryName: "Bebidas" },
];

describe("photo-match", () => {
  it("normaliza tildes, mayúsculas y símbolos", () => {
    assert.equal(normalizeName("  Fainá_Gambeta!! "), "faina gambeta");
  });

  it("coincidencia exacta ignorando extensión, tildes y mayúsculas", () => {
    const r = matchPhoto("MUZZARELLA.JPG", catalog);
    assert.deepEqual([r.kind, r.productId], ["exacta", ID_MUZ]);
  });

  it("coincidencia por ID de producto dentro del nombre del archivo", () => {
    const r = matchPhoto(`foto-${ID_MUZ.toUpperCase()}.png`, catalog);
    assert.deepEqual([r.kind, r.productId], ["id", ID_MUZ]);
  });

  it("sugiere con ruido en el nombre y marca el plato más específico", () => {
    assert.deepEqual(matchPhoto("muzzarella-1.jpg", catalog).productId, ID_MUZ);
    assert.equal(matchPhoto("muzzarella-1.jpg", catalog).kind, "sugerida");
    const r = matchPhoto("IMG muzzarella grande.jpg", catalog);
    assert.deepEqual([r.kind, r.productId], ["sugerida", "22222222-2222-4222-8222-222222222222"]);
  });

  it("no inventa: un nombre que no nombra el plato completo no se asigna", () => {
    assert.deepEqual(matchPhoto("coca.jpg", catalog), { kind: "ninguno", productId: null, candidates: [] });
    assert.equal(matchPhoto("IMG_2034.jpg", catalog).kind, "ninguno");
  });

  it("homónimos: no elige ninguno y devuelve los candidatos", () => {
    const dup = [...catalog, { id: "66666666-6666-4666-8666-666666666666", name: "flan", categoryName: "Cafetería" }];
    const r = matchPhoto("Flan.jpg", dup);
    assert.equal(r.kind, "repetido");
    assert.equal(r.productId, null);
    assert.equal(r.candidates.length, 2);
  });

  it("empate en la sugerencia tampoco elige", () => {
    const tie: MatchProduct[] = [
      { id: "a", name: "Flan casero", categoryName: "Postres" },
      { id: "b", name: "Flan mixto", categoryName: "Postres" },
    ];
    const r = matchPhoto("flan casero mixto.jpg", tie);
    assert.deepEqual([r.kind, r.productId, r.candidates], ["repetido", null, ["a", "b"]]);
  });

  it("estado de cada fila: sin plato, repetido, duplicada, sugerida y ok", () => {
    const dups = duplicatedProducts([{ productId: "x" }, { productId: "x" }, { productId: "y" }, { productId: null }]);
    assert.deepEqual([...dups], ["x"]);
    assert.equal(rowStatus({ productId: null, match: "ninguno", manual: false }, dups), "sin-plato");
    assert.equal(rowStatus({ productId: null, match: "repetido", manual: false }, dups), "repetido");
    assert.equal(rowStatus({ productId: "x", match: "exacta", manual: false }, dups), "duplicada");
    assert.equal(rowStatus({ productId: "y", match: "sugerida", manual: false }, dups), "sugerida");
    assert.equal(rowStatus({ productId: "y", match: "sugerida", manual: true }, dups), "ok");
    assert.equal(isUploadable("duplicada"), false);
    assert.equal(isUploadable("sugerida"), true);
  });
});
