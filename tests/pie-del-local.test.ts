import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { instagramHandle } from "../src/lib/instagram.ts";
import { mapsHref } from "../src/lib/site/maps-link.ts";
import { brandFromConfig } from "../src/lib/email/brand.ts";

const LONG_URL = "https://www.instagram.com/pizzeria.lagambeta?utm_source=ig_web_button_share_sheet";
const ADDRESS = "Paraguay 4402, Palermo";
const FALLBACK = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`La Gambeta, ${ADDRESS}`)}`;

describe("Instagram del pie y de los mails", () => {
  it("una URL con utm da solo el usuario en el pie", () => {
    assert.equal(instagramHandle(LONG_URL), "pizzeria.lagambeta");
    assert.equal(instagramHandle("@pizzeria.lagambeta"), "pizzeria.lagambeta");
  });

  it("una URL con utm da @usuario en la firma del mail", () => {
    assert.equal(brandFromConfig({ local_instagram: LONG_URL }).instagram, "@pizzeria.lagambeta");
  });

  it("un valor inválido no muestra nada", () => {
    for (const bad of ["https://example.com/x", "hola mundo", "", null, 5]) {
      assert.equal(instagramHandle(bad), "");
      assert.equal(brandFromConfig({ local_instagram: bad }).instagram, undefined);
    }
  });
});

describe("mapsHref", () => {
  it("usa la URL configurada si es https de Google Maps", () => {
    const url = "https://www.google.com/maps/place/La+Gambeta/@-34.58,-58.42,17z";
    assert.equal(mapsHref(ADDRESS, url), url);
    assert.equal(mapsHref(ADDRESS, "https://maps.app.goo.gl/abc123"), "https://maps.app.goo.gl/abc123");
  });

  it("cae a la búsqueda por dirección si la URL no es de Google Maps o no es https", () => {
    for (const bad of ["http://maps.google.com/?q=x", "https://evil.test/maps", "javascript:alert(1)", "https://google.com.evil.test/maps"]) {
      assert.equal(mapsHref(ADDRESS, bad), FALLBACK);
    }
  });

  it("cae a la búsqueda por dirección si no hay URL", () => {
    assert.equal(mapsHref(ADDRESS), FALLBACK);
    assert.equal(mapsHref(ADDRESS, ""), FALLBACK);
  });
});
