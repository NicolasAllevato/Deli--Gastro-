/** PDF de la carta en el idioma elegido: textos traducidos, líneas partidas sin cortar con «…» y archivo por idioma. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { renderCartaPdf, wrapText, type CartaPdfSection } from "../src/lib/carta-pdf/render.ts";
import { entradaPdf, nombreArchivoPdf, traducirSecciones } from "../src/lib/carta-pdf/traducir.ts";
import { crearTraductor, IDIOMAS } from "../src/lib/carta/traducciones.ts";
import { TRADUCCIONES_BASE } from "../src/lib/carta/traducciones-base.ts";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const tr = crearTraductor();

/** Secciones con cada texto de la base como nombre y nota, y los títulos de sección reales (los primeros 7). */
function seccionesConTodoLoTraducible(): CartaPdfSection[] {
  const claves = Object.keys(TRADUCCIONES_BASE);
  return [
    { titulo: "Pizzas especiales", columnas: ["8 porciones", "Porción"], estilo: "lista", nota: "Jamón, morrón, aceitunas, huevo duro y verdeo", items: claves.map((k, i) => ({ nombre: k, nota: i % 3 === 0 ? k : null, precios: [25000 + i, 3600] })) },
    { titulo: "Empanadas", columnas: [], estilo: "gustos", items: claves.map((k) => ({ nombre: k, precios: [3500] })) },
    ...claves.slice(0, 7).map((k) => ({ titulo: k, columnas: ["8 porciones", "Porción"], estilo: "lista" as const, nota: k, items: [{ nombre: "Muzzarella", precios: [1000, 300] }] })),
  ];
}

describe("wrapText", () => {
  it("un texto que entra queda intacto en una sola línea", () => {
    assert.deepEqual(wrapText("Muzzarella", "R", 12, 184), ["Muzzarella"]);
  });
  it("parte por palabras en hasta 3 líneas y no pierde palabras", () => {
    const texto = "Fugazzeta recheada con cebola e queijo derretido muito saboroso";
    const lineas = wrapText(texto, "R", 12, 170);
    assert.ok(lineas.length >= 2 && lineas.length <= 3);
    assert.equal(lineas.join(" "), texto);
  });
  it("una palabra más ancha que la línea se parte en trozos", () => {
    const lineas = wrapText("Supercalifragilistico", "R", 12, 80);
    assert.ok(lineas.length >= 2);
    assert.equal(lineas.join(""), "Supercalifragilistico");
  });
  it("solo si pasa del tope recorta la última línea con «…»", () => {
    const lineas = wrapText("palabra ".repeat(60), "R", 12, 100, 3);
    assert.equal(lineas.length, 3);
    assert.ok(lineas[2].endsWith("…"));
  });
});

describe("hojas del PDF", () => {
  const hojas = (n: number) =>
    text(renderCartaPdf({ secciones: [{ titulo: "Bebidas", columnas: [], estilo: "lista", items: Array.from({ length: n }, (_, i) => ({ nombre: `Item ${i}`, precios: [1000] })) }] })).match(/\/Type \/Page /g)?.length;
  it("ajusta el interlineado si eso evita una última hoja con pocos productos", () => {
    const enUna = Math.floor((670 - 236 - 20) / 15.5);
    assert.equal(hojas(enUna + 1), 1);
  });
  it("una carta que necesita otra hoja la sigue teniendo", () => {
    assert.equal(hojas(45), 2);
  });
});

describe("PDF por idioma", () => {
  it("español: sin traducir, pie y «c/u» de siempre", () => {
    const entrada = entradaPdf([{ titulo: "Empanadas", columnas: [], estilo: "gustos", items: [{ nombre: "Pollo", precios: [3500] }] }], tr, "es", "1/1/2026");
    assert.equal(entrada.footer, "Precios vigentes al 1/1/2026. Sujetos a cambios.");
    assert.equal(entrada.sufijoUnico, undefined);
    const s = text(renderCartaPdf(entrada));
    assert.match(s, /\(\$3\.500 c\/u\) Tj/);
    assert.match(s, /\(EMPANADAS\) Tj/);
  });

  it("inglés: título, columnas, nombres, «each» y pie con la moneda", () => {
    const secciones: CartaPdfSection[] = [
      { titulo: "Pizzas", columnas: ["8 porciones", "Porción"], estilo: "lista", items: [{ nombre: "Cuatro Quesos", precios: [33000, null] }] },
      { titulo: "Empanadas", columnas: [], estilo: "gustos", items: [{ nombre: "Pollo", precios: [3500] }] },
    ];
    const s = text(renderCartaPdf(entradaPdf(secciones, tr, "en", "1/1/2026")));
    assert.match(s, /\(\\\(8 slices\\\)\) Tj/);
    assert.match(s, /\(\\\(Slice\\\)\) Tj/);
    assert.match(s, /\(Four cheeses\) Tj/);
    assert.match(s, /\(\$3\.500 each\) Tj/);
    assert.match(s, /Prices valid as of 1\/1\/2026/);
    assert.match(entradaPdf(secciones, tr, "en", "1/1/2026").footer ?? "", /Prices in Argentine pesos \(ARS\)$/);
    assert.doesNotMatch(s, /Cuatro Quesos/);
    assert.match(s, /\(Flavors from the pitch\. A neighborhood table\. Pizza done right\.\) Tj/);
  });

  it("usa los ajustes del local por encima de la base", () => {
    const propio = crearTraductor(new Map([["cuatro quesos", { en: "Quattro formaggi" }]]));
    const out = traducirSecciones([{ titulo: "Pizzas", columnas: [], estilo: "lista", items: [{ nombre: "Cuatro Quesos", precios: [1] }] }], propio, "en");
    assert.equal(out[0].items[0].nombre, "Quattro formaggi");
  });

  it("con todos los textos de la base ningún nombre traducido termina en «…»", () => {
    for (const idioma of IDIOMAS) {
      const secciones = traducirSecciones(seccionesConTodoLoTraducible(), tr, idioma);
      const s = text(renderCartaPdf(entradaPdf(seccionesConTodoLoTraducible(), tr, idioma, "1/1/2026")));
      const cortado = s.match(/\(([^()\\]|\\.)*\\205\) Tj/g);
      assert.equal(cortado, null, `hay «…» en ${idioma}: ${cortado?.slice(0, 3).join(" | ")}`);
      assert.ok(secciones.length > 2);
    }
  });

  it("nombre de archivo por idioma", () => {
    assert.equal(nombreArchivoPdf("es"), "carta-la-gambeta.pdf");
    assert.equal(nombreArchivoPdf("en"), "carta-la-gambeta-en.pdf");
    assert.equal(nombreArchivoPdf("pt"), "carta-la-gambeta-pt.pdf");
  });
});
