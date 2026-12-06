import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reviewUrl } from "../src/lib/google-reviews/review-url.ts";
import { PlaceSearchError, SEARCH_FIELD_MASK, searchPlaceCandidates } from "../src/lib/google-reviews/find-place.ts";

const PLACE = "ChIJ1234567890abcdef";
const KEY = "AIzaSECRETKEY123";

describe("reviewUrl", () => {
  it("con Place ID válido arma el link directo de reseña", () => {
    assert.equal(reviewUrl(PLACE, "https://maps.google.com/?q=x"), `https://search.google.com/local/writereview?placeid=${PLACE}`);
  });
  it("sin Place ID válido usa el link de Maps https", () => {
    assert.equal(reviewUrl("", "https://maps.google.com/?q=x"), "https://maps.google.com/?q=x");
    assert.equal(reviewUrl("corto", "https://maps.app.goo.gl/abc"), "https://maps.app.goo.gl/abc");
  });
  it("rechaza lo que no es https y devuelve null sin datos", () => {
    assert.equal(reviewUrl(undefined, "javascript:alert(1)"), null);
    assert.equal(reviewUrl(null, "http://x.com"), null);
    assert.equal(reviewUrl("", ""), null);
    assert.equal(reviewUrl("a b/../?x", null), null);
  });
});

describe("searchPlaceCandidates", () => {
  it("manda POST con máscara y clave en header, y devuelve hasta 3 candidatos", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const places = [1, 2, 3, 4].map((n) => ({ id: `id${n}`, displayName: { text: `Lugar ${n}` }, formattedAddress: `Calle ${n}` }));
      return new Response(JSON.stringify({ places: [...places, { displayName: { text: "sin id" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await searchPlaceCandidates({ apiKey: KEY, query: "La Gambeta, Paraguay 4402", fetchImpl });
    assert.equal(out.length, 3);
    assert.deepEqual(out[0], { placeId: "id1", name: "Lugar 1", address: "Calle 1" });
    assert.equal(calls[0].url, "https://places.googleapis.com/v1/places:searchText");
    assert.equal(calls[0].init.method, "POST");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers["X-Goog-FieldMask"], SEARCH_FIELD_MASK);
    assert.equal(headers["X-Goog-Api-Key"], KEY);
    assert.match(String(calls[0].init.body), /La Gambeta/);
  });

  it("error de Google no filtra la clave", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
    await assert.rejects(
      () => searchPlaceCandidates({ apiKey: KEY, query: "x", fetchImpl }),
      (e: unknown) => e instanceof PlaceSearchError && !e.message.includes(KEY) && /403/.test(e.message),
    );
  });

  it("falla de red también es PlaceSearchError", async () => {
    const fetchImpl = (async () => { throw new Error(`boom ${KEY}`); }) as unknown as typeof fetch;
    await assert.rejects(
      () => searchPlaceCandidates({ apiKey: KEY, query: "x", fetchImpl }),
      (e: unknown) => e instanceof PlaceSearchError && !e.message.includes(KEY),
    );
  });
});

describe("ruta buscar-place", () => {
  const src = readFileSync("src/app/api/admin/resenas-google/buscar-place/route.ts", "utf8");
  it("exige admin con rate limit, avisa si falta la clave y no la devuelve", () => {
    assert.match(src, /guardAdmin\(req, 10\)/);
    assert.match(src, /Falta la clave de Google Places; cargá el Place ID a mano\./);
    assert.match(src, /status: 503/);
    assert.doesNotMatch(src, /json\([^)]*apiKey/);
  });
});
