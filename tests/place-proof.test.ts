/** Firma de los puntos de /api/geocode: sin ella una dirección nueva no entra a un pedido ni a «Mis direcciones». */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { geocodeQuery, type AddressForm } from "../src/lib/client-address.ts";
const { createOrderSchema } = await import("../src/lib/client-order-body.ts");
const { addressEditNeedsProof, checkPlace, isPlaceVerified, placeKey, placeProofSecret, signGeocoded, signPlace } = await import("../src/lib/place-proof.ts");

const SECRET = "s".repeat(40);
const FORM: AddressForm = { street: "Piedras", number: "1841", floor: "2", between: "", locality: "Lanús", notes: "" };
const POINT = { lat: -34.7, lng: -58.39 };
const Q = geocodeQuery(FORM);

const ENV_KEYS = ["BETTER_AUTH_SECRET", "NEXT_PUBLIC_DEMO_MODE", "NEXT_PUBLIC_DEMO_ALLOWED"] as const;
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.BETTER_AUTH_SECRET = SECRET;
  delete process.env.NEXT_PUBLIC_DEMO_MODE;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("firma del punto", () => {
  it("acepta la firma de ese texto y ese punto", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng);
    assert.ok(checkPlace(SECRET, Q, POINT.lat, POINT.lng, proof));
  });
  it("rechaza un punto alterado, aunque sea apenas", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng);
    assert.equal(checkPlace(SECRET, Q, POINT.lat + 0.000001, POINT.lng, proof), false);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng - 0.01, proof), false);
  });
  it("rechaza otra calle, otra altura u otra localidad", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng);
    for (const other of [{ ...FORM, street: "Mitre" }, { ...FORM, number: "1842" }, { ...FORM, locality: "Avellaneda" }]) {
      assert.equal(checkPlace(SECRET, geocodeQuery(other), POINT.lat, POINT.lng, proof), false);
    }
  });
  it("da lo mismo con tildes, mayúsculas y espacios de más", () => {
    assert.equal(placeKey("  Piedras   1841,  LANÚS "), placeKey("piedras 1841, lanus"));
    const proof = signPlace(SECRET, "piedras 1841, lanus", POINT.lat, POINT.lng);
    assert.ok(checkPlace(SECRET, geocodeQuery({ ...FORM, street: " PIEDRAS ", locality: "Lanús " }), POINT.lat, POINT.lng, proof));
    assert.ok(checkPlace(SECRET, Q, POINT.lat, POINT.lng, proof));
  });
  it("rechaza una firma mal formada o de otro tipo", () => {
    for (const bad of [undefined, null, 42, "", "zz", "ab".repeat(10), signPlace(SECRET, Q, 1, 1)]) {
      assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, bad), false);
    }
  });
  it("rechaza la firma hecha con otro secreto", () => {
    const proof = signPlace("o".repeat(40), Q, POINT.lat, POINT.lng);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, proof), false);
  });
  it("sin secreto no firma ni acepta", () => {
    assert.throws(() => signPlace(null, Q, POINT.lat, POINT.lng));
    assert.equal(checkPlace(null, Q, POINT.lat, POINT.lng, "00"), false);
    delete process.env.BETTER_AUTH_SECRET;
    assert.equal(placeProofSecret(), null);
    assert.throws(() => signGeocoded(Q, POINT));
    process.env.BETTER_AUTH_SECRET = "corto";
    assert.equal(placeProofSecret(), null);
    assert.equal(isPlaceVerified(FORM, POINT, "00"), false);
  });
});

describe("pedido con dirección nueva", () => {
  const proofOf = (q = Q, p = POINT) => signGeocoded(q, p);
  it("sin formulario o sin firma se rechaza", () => {
    assert.equal(isPlaceVerified(undefined, POINT, proofOf()), false);
    assert.equal(isPlaceVerified(FORM, POINT, undefined), false);
  });
  it("con la firma de otra dirección se rechaza", () => {
    const other = proofOf(geocodeQuery({ ...FORM, street: "Mitre" }));
    assert.equal(isPlaceVerified(FORM, POINT, other), false);
  });
  it("con la firma de esta dirección y su punto se acepta (con el form ya normalizado)", () => {
    assert.ok(isPlaceVerified({ ...FORM, street: "  Piedras ", between: "x" }, POINT, proofOf()));
  });
  it("con la dirección a un lado y el punto cerca del local se rechaza", () => {
    assert.equal(isPlaceVerified(FORM, { lat: -34.6, lng: -58.4 }, proofOf()), false);
  });
  it("el cuerpo del pedido acepta proof", () => {
    const body = { items: [{ productId: crypto.randomUUID(), qty: 1 }], address: { address: "x y z 1", ...POINT }, proof: "ab", paymentMethod: "Efectivo" };
    assert.ok(createOrderSchema.safeParse(body).success);
  });
});

describe("modo demo", () => {
  it("omite la verificación (solo existe fuera de producción)", () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    assert.ok(isPlaceVerified(undefined, POINT, undefined));
    assert.ok(isPlaceVerified(FORM, POINT, "mala"));
  });
  it("en producción sin autorización explícita no se omite", () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    const nodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.NEXT_PUBLIC_DEMO_ALLOWED;
    try {
      assert.equal(isPlaceVerified(FORM, POINT, "mala"), false);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = nodeEnv;
    }
  });
});

describe("editar una dirección guardada", () => {
  const saved = { form: FORM, ...POINT };
  it("alias, piso, entre calles, referencias y principal no piden firma", () => {
    assert.equal(addressEditNeedsProof(saved, {}), false);
    assert.equal(addressEditNeedsProof(saved, { form: { ...FORM, floor: "5", between: "A y B", notes: "timbre" }, ...POINT }), false);
  });
  it("cambiar calle, altura o localidad la pide", () => {
    for (const form of [{ ...FORM, street: "Mitre" }, { ...FORM, number: "9" }, { ...FORM, locality: "Banfield" }]) {
      assert.ok(addressEditNeedsProof(saved, { form, ...POINT }));
    }
  });
  it("cambiar solo el punto la pide; mayúsculas o tildes no", () => {
    assert.ok(addressEditNeedsProof(saved, { form: FORM, lat: POINT.lat + 0.1, lng: POINT.lng }));
    assert.equal(addressEditNeedsProof(saved, { form: { ...FORM, locality: "LANUS" }, ...POINT }), false);
  });
});
