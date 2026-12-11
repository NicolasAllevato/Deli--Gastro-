import { describe, it } from "node:test";
import assert from "node:assert/strict";

const {
  formatAddressText, geocodeQuery, deliveryDetails, isAddressSearchable, resolveAddressSearch, normalizeAddressForm, EMPTY_ADDRESS_FORM,
} = await import("../src/lib/client-address.ts");
const { addressFormSchema } = await import("../src/lib/client-order-schema.ts");

const form = { ...EMPTY_ADDRESS_FORM, street: "  Piedras ", number: "1841", floor: "3 B", between: "Sáenz Peña y Mitre", locality: "Lanús", notes: "Portón negro" };
const NEAR = { lat: -34.7, lng: -58.39 };

describe("dirección en campos", () => {
  it("arma el texto «Calle Altura, Piso, Localidad»", () => {
    assert.equal(formatAddressText(form), "Piedras 1841, 3 B, Lanús");
  });

  it("sin piso no deja comas de más", () => {
    assert.equal(formatAddressText({ ...form, floor: "" }), "Piedras 1841, Lanús");
  });

  it("la búsqueda va sin piso: «calle altura, localidad»", () => {
    assert.equal(geocodeQuery(form), "Piedras 1841, Lanús");
  });

  it("entre calles y referencias van a las notas; el piso no", () => {
    assert.equal(deliveryDetails(form), "Entre Sáenz Peña y Mitre · Ref: Portón negro");
    assert.equal(deliveryDetails({ ...form, between: "", notes: "" }), "");
  });

  it("solo se busca con calle, altura y localidad", () => {
    assert.equal(isAddressSearchable(form), true);
    assert.equal(isAddressSearchable({ ...form, number: "" }), false);
    assert.equal(isAddressSearchable({ ...form, locality: " " }), false);
  });

  it("normaliza espacios", () => {
    assert.equal(normalizeAddressForm({ ...form, street: "  25  de   Mayo " }).street, "25 de Mayo");
  });
});

describe("elección del resultado de la búsqueda", () => {
  const hit = { label: "1841, Piedras, Lanús, Buenos Aires", lat: -34.701, lng: -58.391 };

  it("un resultado único con la altura se toma solo", () => {
    const r = resolveAddressSearch("Piedras 1841, Lanús", [hit], NEAR);
    assert.deepEqual(r.match, hit);
    assert.equal(r.candidates.length, 1);
  });

  it("sin la altura en el resultado no hay match, pero sí candidatos para elegir", () => {
    const street = { label: "Piedras, Lanús, Buenos Aires", lat: -34.701, lng: -58.391 };
    const r = resolveAddressSearch("Piedras 1841, Lanús", [street], NEAR);
    assert.equal(r.match, null);
    assert.deepEqual(r.candidates, [street]);
  });

  it("resultados lejanos del local no son candidatos", () => {
    const far = { label: "1841, Piedras, Rosario", lat: -32.95, lng: -60.65 };
    const r = resolveAddressSearch("Piedras 1841, Rosario", [far], NEAR);
    assert.equal(r.match, null);
    assert.deepEqual(r.candidates, []);
  });

  it("dos resultados separados son ambiguos", () => {
    const other = { label: "1841, Piedras, Lanús", lat: -34.72, lng: -58.43 };
    assert.equal(resolveAddressSearch("Piedras 1841, Lanús", [hit, other], NEAR).match, null);
  });
});

describe("zod de la dirección", () => {
  it("acepta el formulario y completa los opcionales", () => {
    const r = addressFormSchema.parse({ street: "Piedras", number: "1841", locality: "Lanús" });
    assert.equal(r.floor, "");
  });

  it("rechaza campos vacíos o demasiado largos", () => {
    assert.equal(addressFormSchema.safeParse({ street: "Piedras", number: "", locality: "Lanús" }).success, false);
    assert.equal(addressFormSchema.safeParse({ street: "x".repeat(81), number: "1", locality: "Lanús" }).success, false);
    assert.equal(addressFormSchema.safeParse({ street: "Piedras", number: "1", locality: "Lanús", notes: "x".repeat(121) }).success, false);
  });
});
