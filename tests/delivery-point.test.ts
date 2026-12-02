import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GEO_OPTIONS,
  confirmDeliveryText,
  confirmDeliveryTitle,
  requestBrowserPoint,
  sanitizePoint,
  shortAddress,
  shouldShowGeoHint,
  type GeolocationLike,
} from "../src/lib/delivery-point.ts";

const okGeo = (lat: number, lng: number, accuracy: number): GeolocationLike => ({
  getCurrentPosition: (ok) => ok({ coords: { latitude: lat, longitude: lng, accuracy } }),
});
const failGeo = (code: number): GeolocationLike => ({ getCurrentPosition: (_ok, err) => err({ code }) });

describe("requestBrowserPoint", () => {
  it("devuelve el punto con la precisión del navegador", async () => {
    const r = await requestBrowserPoint(okGeo(-34.6, -58.4, 25));
    assert.deepEqual(r, { point: { lat: -34.6, lng: -58.4, accuracy: 25 }, failure: null });
  });

  it("pide alta precisión, 10 s de espera y caché de 60 s", async () => {
    let seen: unknown;
    await requestBrowserPoint({ getCurrentPosition: (ok, _e, o) => { seen = o; ok({ coords: { latitude: 1, longitude: 1, accuracy: 1 } }); } });
    assert.deepEqual(seen, GEO_OPTIONS);
    assert.deepEqual(GEO_OPTIONS, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 });
  });

  it("permiso denegado: sin punto y motivo denied (no bloquea)", async () => {
    assert.deepEqual(await requestBrowserPoint(failGeo(1)), { point: null, failure: "denied" });
  });

  it("timeout del navegador y posición no disponible", async () => {
    assert.deepEqual(await requestBrowserPoint(failGeo(3)), { point: null, failure: "timeout" });
    assert.deepEqual(await requestBrowserPoint(failGeo(2)), { point: null, failure: "unavailable" });
  });

  it("si el navegador nunca responde, corta por el tiempo máximo", async () => {
    const hang: GeolocationLike = { getCurrentPosition: () => {} };
    assert.deepEqual(await requestBrowserPoint(hang, 20), { point: null, failure: "timeout" });
  });

  it("sin API de geolocalización o si lanza, no rompe", async () => {
    assert.deepEqual(await requestBrowserPoint(undefined), { point: null, failure: "unsupported" });
    const boom: GeolocationLike = { getCurrentPosition: () => { throw new Error("x"); } };
    assert.deepEqual(await requestBrowserPoint(boom), { point: null, failure: "unavailable" });
  });

  it("descarta coordenadas fuera de rango", async () => {
    assert.deepEqual(await requestBrowserPoint(okGeo(95, 10, 5)), { point: null, failure: "unavailable" });
  });
});

describe("sanitizePoint", () => {
  it("acepta rangos válidos y anula una precisión inválida sin descartar el punto", () => {
    assert.deepEqual(sanitizePoint(-34, -58, 12), { lat: -34, lng: -58, accuracy: 12 });
    assert.deepEqual(sanitizePoint(-34, -58, -1), { lat: -34, lng: -58, accuracy: null });
    assert.deepEqual(sanitizePoint(-34, -58, 200_000), { lat: -34, lng: -58, accuracy: null });
  });

  it("rechaza lat/lng fuera de rango o no finitos", () => {
    assert.equal(sanitizePoint(91, 0, 1), null);
    assert.equal(sanitizePoint(0, -181, 1), null);
    assert.equal(sanitizePoint(Number.NaN, 0, 1), null);
  });
});

describe("aviso suave", () => {
  it("sale solo la primera vez que falla", () => {
    assert.equal(shouldShowGeoHint("denied", false), true);
    assert.equal(shouldShowGeoHint("denied", true), false);
    assert.equal(shouldShowGeoHint(null, false), false);
  });
});

describe("confirmación de entrega", () => {
  it("usa la dirección corta (antes de la coma, recortada)", () => {
    assert.equal(shortAddress("Av. Corrientes 1234, CABA, Buenos Aires"), "Av. Corrientes 1234");
    assert.equal(shortAddress(null), "");
    assert.ok(shortAddress("x".repeat(80)).length <= 40);
  });

  it("arma título y texto con y sin dirección", () => {
    assert.equal(confirmDeliveryTitle("#A1"), "¿Confirmás la entrega del pedido #A1?");
    assert.match(confirmDeliveryText("Mitre 50, Lanús"), /Mitre 50/);
    assert.doesNotMatch(confirmDeliveryText(null), / en /);
  });
});
