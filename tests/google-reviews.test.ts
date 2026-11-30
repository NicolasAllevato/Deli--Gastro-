import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createPlacesSource, parsePlaceDetails, PLACES_FIELD_MASK } from "../src/lib/google-reviews/places.ts";
import { clearGoogleReviewsCache, getGoogleReviews, REVIEWS_TTL_MS } from "../src/lib/google-reviews/service.ts";
import { ReviewsSourceError, type ReviewsSource } from "../src/lib/google-reviews/types.ts";

const PLACE = "ChIJ1234567890abcdef";
const KEY = "AIzaSECRETKEY123";

const apiBody = {
  id: PLACE,
  displayName: { text: "La Gambeta Pizzería" },
  rating: 4.6,
  userRatingCount: 321,
  googleMapsUri: "https://maps.google.com/?cid=123",
  reviews: [
    {
      rating: 5,
      text: { text: "Excelente" },
      relativePublishTimeDescription: "hace 2 semanas",
      authorAttribution: { displayName: "Ana", uri: "https://www.google.com/maps/contrib/1", photoUri: "https://lh3.googleusercontent.com/a" },
    },
    {
      rating: 4,
      originalText: { text: "Muy rica" },
      relativePublishTimeDescription: "hace un mes",
      authorAttribution: { displayName: "Beto", uri: "javascript:alert(1)", photoUri: "http://insecure/x.png" },
    },
    { text: { text: "sin rating" } },
  ],
};

function fakeFetch(status: number, body: unknown, calls: Array<{ url: string; init: RequestInit }> = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

beforeEach(() => clearGoogleReviewsCache());

describe("parseo de Place Details", () => {
  it("devuelve promedio de Google, cantidad total y reseñas con atribución", () => {
    const data = parsePlaceDetails(PLACE, apiBody);
    assert.equal(data.rating, 4.6);
    assert.equal(data.totalCount, 321);
    assert.equal(data.mapsUrl, "https://maps.google.com/?cid=123");
    assert.equal(data.reviews.length, 2);
    assert.deepEqual(
      [data.reviews[0].authorName, data.reviews[0].authorUrl, data.reviews[0].authorPhotoUrl, data.reviews[0].relativeTime],
      ["Ana", "https://www.google.com/maps/contrib/1", "https://lh3.googleusercontent.com/a", "hace 2 semanas"],
    );
    assert.equal(data.recentAverage, 4.5);
  });

  it("descarta links que no son https y usa originalText de respaldo", () => {
    const [, second] = parsePlaceDetails(PLACE, apiBody).reviews;
    assert.equal(second.authorUrl, null);
    assert.equal(second.authorPhotoUrl, null);
    assert.equal(second.text, "Muy rica");
  });

  it("tolera una respuesta vacía", () => {
    const data = parsePlaceDetails(PLACE, {});
    assert.equal(data.rating, null);
    assert.equal(data.totalCount, 0);
    assert.deepEqual(data.reviews, []);
    assert.equal(data.recentAverage, null);
  });

  it("limita a 5 reseñas", () => {
    const many = { reviews: Array.from({ length: 9 }, () => ({ rating: 5 })) };
    assert.equal(parsePlaceDetails(PLACE, many).reviews.length, 5);
  });
});

describe("fuente Places API", () => {
  it("pide solo los campos acordados y manda la clave por header", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const source = createPlacesSource({ apiKey: KEY, fetchImpl: fakeFetch(200, apiBody, calls) });
    await source.fetchReviews(PLACE);
    assert.equal(PLACES_FIELD_MASK, "id,displayName,rating,userRatingCount,reviews,googleMapsUri");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers["X-Goog-FieldMask"], PLACES_FIELD_MASK);
    assert.equal(headers["X-Goog-Api-Key"], KEY);
    assert.ok(calls[0].url.startsWith(`https://places.googleapis.com/v1/places/${PLACE}`));
    assert.ok(!calls[0].url.includes(KEY), "la clave no va en la URL");
  });

  it("rechaza un place_id con caracteres raros sin llamar a Google", async () => {
    let called = false;
    const source = createPlacesSource({ apiKey: KEY, fetchImpl: (async () => { called = true; return new Response("{}"); }) as typeof fetch });
    await assert.rejects(source.fetchReviews("../../admin"), ReviewsSourceError);
    assert.equal(called, false);
  });
});

describe("servicio con caché", () => {
  it("sin clave: no configurado y sin llamar a la red", async () => {
    let called = false;
    const fetchImpl = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
    assert.deepEqual(await getGoogleReviews({ apiKey: "", placeId: PLACE, fetchImpl }), { status: "not_configured", missing: "key" });
    assert.deepEqual(await getGoogleReviews({ apiKey: undefined, placeId: PLACE, fetchImpl }), { status: "not_configured", missing: "key" });
    assert.equal(called, false);
  });

  it("sin place_id (o inválido): no configurado", async () => {
    for (const placeId of [undefined, "", "  ", "x y", 42]) {
      assert.deepEqual(await getGoogleReviews({ apiKey: KEY, placeId }), { status: "not_configured", missing: "place_id" });
    }
  });

  it("cachea por 1 hora y vuelve a consultar después", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = fakeFetch(200, apiBody, calls);
    let now = 1_000;
    const deps = { apiKey: KEY, placeId: PLACE, fetchImpl, now: () => now };
    const first = await getGoogleReviews(deps);
    now += REVIEWS_TTL_MS - 1;
    await getGoogleReviews(deps);
    assert.equal(calls.length, 1);
    now += 2;
    await getGoogleReviews(deps);
    assert.equal(calls.length, 2);
    assert.equal(first.status, "ok");
  });

  it("la atribución llega completa al resultado", async () => {
    const result = await getGoogleReviews({ apiKey: KEY, placeId: PLACE, fetchImpl: fakeFetch(200, apiBody) });
    assert.equal(result.status, "ok");
    if (result.status !== "ok") return;
    assert.ok(result.data.mapsUrl);
    for (const r of result.data.reviews) {
      assert.ok(r.authorName);
      assert.equal(typeof r.relativeTime, "string");
    }
  });

  it("un error de Google no filtra la clave y no se cachea", async () => {
    let calls = 0;
    const source: ReviewsSource = {
      async fetchReviews() {
        calls += 1;
        throw new ReviewsSourceError(`fallo con ${KEY}`);
      },
    };
    const result = await getGoogleReviews({ apiKey: KEY, placeId: PLACE, source });
    assert.equal(result.status, "error");
    assert.ok(!JSON.stringify(result).includes(KEY));
    await getGoogleReviews({ apiKey: KEY, placeId: PLACE, source });
    assert.equal(calls, 2);
  });

  it("un 403 de Google se informa sin datos sensibles", async () => {
    const result = await getGoogleReviews({ apiKey: KEY, placeId: PLACE, fetchImpl: fakeFetch(403, { error: { message: `key ${KEY} denied` } }) });
    assert.equal(result.status, "error");
    assert.ok(!JSON.stringify(result).includes(KEY));
  });

  it("permite cambiar la fuente (Business Profile) sin tocar el servicio", async () => {
    const source: ReviewsSource = { fetchReviews: async (placeId) => parsePlaceDetails(placeId, { rating: 5, userRatingCount: 1 }) };
    const result = await getGoogleReviews({ apiKey: KEY, placeId: PLACE, source });
    assert.equal(result.status, "ok");
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : [full];
  });
}

describe("términos de Google y portal", () => {
  it("el módulo no escribe en la base (solo guarda el place_id vía /api/config)", () => {
    for (const file of sourceFiles("src/lib/google-reviews")) {
      const code = readFileSync(file, "utf8");
      assert.ok(!/\.(insert|upsert|update)\(|setConfig|INSERT INTO/i.test(code), `${file} escribe en la base`);
    }
  });

  it("la clave solo se lee del lado servidor", () => {
    const clientFiles = ["src/app/admin/informes/GoogleReviewsCard.tsx", "src/components/google-reviews/GoogleReviewsView.tsx"];
    for (const file of clientFiles) assert.ok(!readFileSync(file, "utf8").includes("GOOGLE_PLACES_API_KEY") || /secreto GOOGLE_PLACES_API_KEY/.test(readFileSync(file, "utf8")));
    assert.ok(!readFileSync("src/components/google-reviews/GoogleReviewsView.tsx", "utf8").includes("process.env"));
  });

  it("el link «Dejar reseña en Google» sale de google_maps_url y no está hardcodeado", () => {
    const form = readFileSync("src/app/cliente/resenas/[orderId]/ResenaForm.tsx", "utf8");
    assert.ok(form.includes("href={mapsUrl}"));
    assert.ok(!form.includes("Deli+Gastro"));
    assert.ok(readFileSync("src/lib/google-reviews/server.ts", "utf8").includes("google_maps_url"));
  });

  it("la vista muestra la atribución obligatoria", () => {
    const view = readFileSync("src/components/google-reviews/GoogleReviewsView.tsx", "utf8");
    for (const needle of ["authorUrl", "authorPhotoUrl", "relativeTime", "Reseñas de Google", "mapsUrl"]) assert.ok(view.includes(needle), needle);
  });
});
