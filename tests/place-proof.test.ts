/** Firma de los puntos de /api/geocode: sin ella una dirección nueva no entra a un pedido ni a «Mis direcciones». */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { geocodeQuery, type AddressForm } from "../src/lib/client-address.ts";
const { createOrderSchema } = await import("../src/lib/client-order-body.ts");
const { addressEditNeedsProof, checkPlace, resolvePlace, placeKey, placeProofSecret, signGeocoded, signPlace, signSearch } = await import("../src/lib/place-proof.ts");

const SECRET = "s".repeat(40);
const FORM: AddressForm = { street: "Piedras", number: "1841", floor: "2", between: "", locality: "Lanús", notes: "" };
const POINT = { lat: -34.7, lng: -58.39 };
const Q = geocodeQuery(FORM);
const OK = { verified: true, label: "Piedras 1841, Lanús, Buenos Aires" };
const DUDOSO = { verified: false, label: "Piedras 1800, Lanús Este, Buenos Aires" };
/** Lo que manda el navegador con un punto firmado. */
const sent = (c: { verified: boolean; label: string }) => ({ verified: c.verified, mapLabel: c.label });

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
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng, OK);
    assert.ok(checkPlace(SECRET, Q, POINT.lat, POINT.lng, OK, proof));
  });
  it("rechaza un punto alterado, aunque sea apenas", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng, OK);
    assert.equal(checkPlace(SECRET, Q, POINT.lat + 0.000001, POINT.lng, OK, proof), false);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng - 0.01, OK, proof), false);
  });
  it("rechaza otra calle, otra altura u otra localidad", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng, OK);
    for (const other of [{ ...FORM, street: "Mitre" }, { ...FORM, number: "1842" }, { ...FORM, locality: "Avellaneda" }]) {
      assert.equal(checkPlace(SECRET, geocodeQuery(other), POINT.lat, POINT.lng, OK, proof), false);
    }
  });
  it("da lo mismo con tildes, mayúsculas y espacios de más", () => {
    assert.equal(placeKey("  Piedras   1841,  LANÚS "), placeKey("piedras 1841, lanus"));
    const proof = signPlace(SECRET, "piedras 1841, lanus", POINT.lat, POINT.lng, OK);
    assert.ok(checkPlace(SECRET, geocodeQuery({ ...FORM, street: " PIEDRAS ", locality: "Lanús " }), POINT.lat, POINT.lng, OK, proof));
    assert.ok(checkPlace(SECRET, Q, POINT.lat, POINT.lng, OK, proof));
  });
  it("rechaza una firma mal formada o de otro tipo", () => {
    for (const bad of [undefined, null, 42, "", "zz", "ab".repeat(10), signPlace(SECRET, Q, 1, 1, OK)]) {
      assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, OK, bad), false);
    }
  });
  it("rechaza la firma hecha con otro secreto", () => {
    const proof = signPlace("o".repeat(40), Q, POINT.lat, POINT.lng, OK);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, OK, proof), false);
  });
  it("sin secreto no firma ni acepta", () => {
    assert.throws(() => signPlace(null, Q, POINT.lat, POINT.lng, OK));
    assert.equal(checkPlace(null, Q, POINT.lat, POINT.lng, OK, "00"), false);
    delete process.env.BETTER_AUTH_SECRET;
    assert.equal(placeProofSecret(), null);
    assert.throws(() => signGeocoded(Q, POINT, OK));
    process.env.BETTER_AUTH_SECRET = "corto";
    assert.equal(placeProofSecret(), null);
    assert.equal(resolvePlace(FORM, POINT, "00", sent(OK)).ok, false);
  });
});

describe("firma v2: confianza y etiqueta", () => {
  it("la firma de una etiqueta o de una confianza alterada se rechaza", () => {
    const proof = signPlace(SECRET, Q, POINT.lat, POINT.lng, OK);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, { ...OK, label: "Otro lugar, Lanús" }, proof), false);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, { ...OK, verified: false }, proof), false);
    const dudosa = signPlace(SECRET, Q, POINT.lat, POINT.lng, DUDOSO);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, { ...DUDOSO, verified: true }, dudosa), false);
    assert.ok(checkPlace(SECRET, Q, POINT.lat, POINT.lng, DUDOSO, dudosa));
  });
  it("una firma v1 (sin confianza ni etiqueta) ya no vale", async () => {
    const { createHmac } = await import("node:crypto");
    const v1 = createHmac("sha256", SECRET).update(JSON.stringify(["place-proof:v1", placeKey(Q), POINT.lat, POINT.lng])).digest("hex");
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, OK, v1), false);
    assert.equal(checkPlace(SECRET, Q, POINT.lat, POINT.lng, DUDOSO, v1), false);
  });
  it("la etiqueta se firma limpia: sin HTML, sin espacios de más y a lo sumo 200", () => {
    const sucia = `  <b>Piedras</b>\n 1841 ${"x".repeat(300)}`;
    const proof = signGeocoded(Q, POINT, { verified: false, label: sucia });
    const res = resolvePlace(FORM, POINT, proof, { verified: false, mapLabel: sucia });
    assert.ok(res.ok);
    assert.ok(res.confidence.mapLabel.length <= 200);
    assert.ok(!/[<>\n]/.test(res.confidence.mapLabel));
  });
});

describe("dirección nueva: la confianza sale de la firma", () => {
  const proofOf = (claim = OK, q = Q, p = POINT) => signGeocoded(q, p, claim);
  it("sin formulario o sin firma se rechaza", () => {
    assert.equal(resolvePlace(undefined, POINT, proofOf(), sent(OK)).ok, false);
    assert.equal(resolvePlace(FORM, POINT, undefined, sent(OK)).ok, false);
  });
  it("con la firma de otra dirección se rechaza", () => {
    const other = proofOf(OK, geocodeQuery({ ...FORM, street: "Mitre" }));
    assert.equal(resolvePlace(FORM, POINT, other, sent(OK)).ok, false);
  });
  it("con la firma de esta dirección y su punto se acepta como verificada (con el form ya normalizado)", () => {
    const res = resolvePlace({ ...FORM, street: "  Piedras ", between: "x" }, POINT, proofOf(), sent(OK));
    assert.deepEqual(res, { ok: true, confidence: { verified: true, mapLabel: OK.label } });
  });
  it("un punto elegido entre candidatos queda sin verificar, con su etiqueta", () => {
    const res = resolvePlace(FORM, POINT, proofOf(DUDOSO), sent(DUDOSO));
    assert.deepEqual(res, { ok: true, confidence: { verified: false, mapLabel: DUDOSO.label } });
  });
  it("nadie declara verified: true por su cuenta", () => {
    // El punto salió como candidato (firmado con verified: false) y el cliente manda verified: true.
    assert.equal(resolvePlace(FORM, POINT, proofOf(DUDOSO), { verified: true, mapLabel: DUDOSO.label }).ok, false);
    // Con la firma de otro punto o de otra dirección verificada tampoco.
    assert.equal(resolvePlace(FORM, POINT, proofOf(OK, Q, { lat: -34.71, lng: -58.39 }), sent(OK)).ok, false);
    // Sin firma.
    assert.equal(resolvePlace(FORM, POINT, undefined, { verified: true, mapLabel: OK.label }).ok, false);
    assert.equal(resolvePlace(FORM, POINT, "", { verified: true, mapLabel: "" }).ok, false);
  });
  it("cambiar la etiqueta firmada se rechaza; omitir verified en un punto verificado también", () => {
    assert.equal(resolvePlace(FORM, POINT, proofOf(OK), { verified: true, mapLabel: "Otra calle 1" }).ok, false);
    assert.equal(resolvePlace(FORM, POINT, proofOf(OK), { mapLabel: OK.label }).ok, false);
  });
  it("omitir verified en un punto sin verificar es el lado seguro: pasa como sin verificar", () => {
    const res = resolvePlace(FORM, POINT, proofOf(DUDOSO), { mapLabel: DUDOSO.label });
    assert.deepEqual(res, { ok: true, confidence: { verified: false, mapLabel: DUDOSO.label } });
  });
  it("con la dirección a un lado y el punto cerca del local se rechaza", () => {
    assert.equal(resolvePlace(FORM, { lat: -34.6, lng: -58.4 }, proofOf(), sent(OK)).ok, false);
  });
  it("el cuerpo del pedido acepta proof, verified y mapLabel", () => {
    const body = { items: [{ productId: crypto.randomUUID(), qty: 1 }], address: { address: "x y z 1", ...POINT }, proof: "ab", verified: false, mapLabel: "Lugar", paymentMethod: "Efectivo" };
    const parsed = createOrderSchema.safeParse(body);
    assert.ok(parsed.success);
    assert.equal(createOrderSchema.safeParse({ ...body, mapLabel: "x".repeat(201) }).success, false);
  });
});

describe("firma de la búsqueda (/api/geocode)", () => {
  const MATCH = { label: "Piedras 1841, Lanús, Argentina", ...POINT };
  const OTRO = { label: "Piedras 1800, Lanús Este", lat: -34.71, lng: -58.4 };
  it("solo la coincidencia única sale verificada; los candidatos, no", () => {
    const out = signSearch(Q, { match: null, candidates: [MATCH, OTRO] });
    assert.equal(out.match, null);
    assert.deepEqual(out.candidates.map((c) => c.verified), [false, false]);
  });
  it("si el mismo punto está en match y en candidates va como verificado", () => {
    const out = signSearch(Q, { match: MATCH, candidates: [OTRO, MATCH] });
    assert.equal(out.match?.verified, true);
    assert.deepEqual(out.candidates.map((c) => c.verified), [false, true]);
  });
  it("cada firma sirve para su punto, su confianza y su etiqueta, y para nada más", () => {
    const out = signSearch(Q, { match: MATCH, candidates: [OTRO, MATCH] });
    const [otro, igual] = out.candidates;
    assert.ok(resolvePlace(FORM, OTRO, otro!.proof, { verified: false, mapLabel: otro!.label }).ok);
    assert.equal(resolvePlace(FORM, OTRO, otro!.proof, { verified: true, mapLabel: otro!.label }).ok, false);
    assert.equal(resolvePlace(FORM, MATCH, igual!.proof, { verified: false, mapLabel: igual!.label }).ok, false);
    assert.deepEqual(resolvePlace(FORM, MATCH, igual!.proof, { verified: true, mapLabel: igual!.label }), { ok: true, confidence: { verified: true, mapLabel: igual!.label } });
  });
  it("la etiqueta que se devuelve ya va limpia", () => {
    const out = signSearch(Q, { match: { ...MATCH, label: "<b>Piedras</b>" }, candidates: [] });
    assert.equal(out.match?.label, "b Piedras /b");
  });
});

describe("modo demo", () => {
  it("omite la verificación (solo existe fuera de producción)", () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    assert.deepEqual(resolvePlace(undefined, POINT, undefined, {}), { ok: true, confidence: { verified: true, mapLabel: "" } });
    assert.deepEqual(resolvePlace(FORM, POINT, "mala", { verified: false, mapLabel: "Defensa 800" }), { ok: true, confidence: { verified: false, mapLabel: "Defensa 800" } });
  });
  it("en producción sin autorización explícita no se omite", () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    const nodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.NEXT_PUBLIC_DEMO_ALLOWED;
    try {
      assert.equal(resolvePlace(FORM, POINT, "mala", { verified: true }).ok, false);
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
