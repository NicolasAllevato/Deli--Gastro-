/**
 * Pedido con dirección guardada (`addressId`): el servidor toma texto y coordenadas de la base, un id ajeno se rechaza igual que uno
 * inexistente. También los esquemas de las rutas de direcciones y de la preferencia de pago.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import * as addr from "../src/lib/data/client-addresses.ts";

const { createOrderSchema } = await import("../src/lib/client-order-body.ts");
const { resolveOrderAddress } = await import("../src/lib/client-order-address.ts");
const { createAddressSchema, updateAddressSchema, profilePatchSchema, guessAddressForm, addressKey, labelOrDefault } = await import("../src/lib/client-addresses-schema.ts");

const PRODUCT = "11111111-1111-4111-8111-111111111111";
const ITEMS = [{ productId: PRODUCT, qty: 1 }];
const FORM = { street: "Piedras", number: "1841", locality: "Lanús" };
const POINT = { address: "Piedras 1841, Lanús", lat: -34.7, lng: -58.39 };

describe("cuerpo del pedido", () => {
  it("acepta una dirección nueva o una guardada, nunca las dos ni ninguna", () => {
    assert.ok(createOrderSchema.safeParse({ items: ITEMS, address: POINT, paymentMethod: "Efectivo" }).success);
    assert.ok(createOrderSchema.safeParse({ items: ITEMS, addressId: crypto.randomUUID(), paymentMethod: "Efectivo" }).success);
    assert.equal(createOrderSchema.safeParse({ items: ITEMS, paymentMethod: "Efectivo" }).success, false);
    assert.equal(createOrderSchema.safeParse({ items: ITEMS, address: POINT, addressId: crypto.randomUUID(), paymentMethod: "Efectivo" }).success, false);
  });
  it("rechaza un addressId que no es un id y un alias demasiado largo", () => {
    assert.equal(createOrderSchema.safeParse({ items: ITEMS, addressId: "x", paymentMethod: "Efectivo" }).success, false);
    assert.equal(createOrderSchema.safeParse({ items: ITEMS, address: POINT, addressLabel: "x".repeat(31), paymentMethod: "Efectivo" }).success, false);
  });
});

describe("dirección del pedido", () => {
  const setup = async () => {
    const db = createTestDb();
    seed(db);
    const made = await addr.createOwnAddress(db, actors.ana, { label: "Casa", form: { ...FORM, floor: "2", between: "Mitre y Sáenz Peña", notes: "Portón negro" }, lat: -34.7001, lng: -58.3901 });
    assert.ok(made.ok);
    return { db, id: made.ok ? made.address.id : "" };
  };

  it("con addressId usa el texto, la ficha y las coordenadas de la base, no las del cuerpo", async () => {
    const { db, id } = await setup();
    const body = createOrderSchema.parse({ items: ITEMS, addressId: id, address: undefined, notes: "sin cebolla", paymentMethod: "Efectivo" });
    const r = await resolveOrderAddress((x) => addr.getOwnAddress(db, actors.ana, x), body);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.value.point, { address: "Piedras 1841, 2, Lanús", lat: -34.7001, lng: -58.3901 });
    assert.equal(r.value.notes, "Entre Mitre y Sáenz Peña · Ref: Portón negro · sin cebolla");
  });
  it("una dirección de otro cliente o inexistente: 404 idéntico", async () => {
    const { db, id } = await setup();
    const ajeno = await resolveOrderAddress((x) => addr.getOwnAddress(db, actors.beto, x), { addressId: id });
    const inexistente = await resolveOrderAddress((x) => addr.getOwnAddress(db, actors.beto, x), { addressId: crypto.randomUUID() });
    assert.deepEqual(ajeno, { ok: false, status: 404, error: "No encontramos esa dirección." });
    assert.deepEqual(inexistente, ajeno);
  });
  it("sin addressId sigue el camino de hoy: el texto se arma con los campos y las coordenadas son las del cuerpo", async () => {
    const r = await resolveOrderAddress(async () => null, { address: { address: "texto del cliente", lat: -34.6, lng: -58.4 }, addressForm: { ...FORM, floor: "", between: "", notes: "" } });
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.value.point, { address: "Piedras 1841, Lanús", lat: -34.6, lng: -58.4 });
  });
  it("sin ninguna dirección: 400", async () => {
    assert.deepEqual(await resolveOrderAddress(async () => null, {}), { ok: false, status: 400, error: "Indicá la dirección de entrega" });
  });
});

describe("esquemas de direcciones y preferencia", () => {
  it("alta: valida campos y rango de coordenadas", () => {
    assert.ok(createAddressSchema.safeParse({ label: "Casa", form: FORM, lat: -34.7, lng: -58.39 }).success);
    assert.equal(createAddressSchema.safeParse({ form: FORM, lat: 91, lng: -58 }).success, false);
    assert.equal(createAddressSchema.safeParse({ form: FORM, lat: -34, lng: -181 }).success, false);
    assert.equal(createAddressSchema.safeParse({ form: { ...FORM, street: "ab" }, lat: -34, lng: -58 }).success, false);
    assert.equal(createAddressSchema.safeParse({ label: "x".repeat(31), form: FORM, lat: -34, lng: -58 }).success, false);
    assert.equal(createAddressSchema.safeParse({ form: FORM, lat: "-34", lng: -58 }).success, false);
  });
  it("edición: la dirección y su ubicación van juntas y debe haber algo para cambiar", () => {
    assert.ok(updateAddressSchema.safeParse({ label: "Trabajo" }).success);
    assert.ok(updateAddressSchema.safeParse({ makeDefault: true }).success);
    assert.ok(updateAddressSchema.safeParse({ form: FORM, lat: -34, lng: -58 }).success);
    assert.equal(updateAddressSchema.safeParse({ form: FORM }).success, false);
    assert.equal(updateAddressSchema.safeParse({ lat: -34, lng: -58 }).success, false);
    assert.equal(updateAddressSchema.safeParse({}).success, false);
    assert.equal(updateAddressSchema.safeParse({ makeDefault: false }).success, false);
  });
  it("preferencia de pago: Mercado Pago, Efectivo o ninguna; nada más", () => {
    for (const v of ["Mercado Pago", "Efectivo", null]) assert.ok(profilePatchSchema.safeParse({ preferredPayment: v }).success);
    assert.equal(profilePatchSchema.safeParse({ preferredPayment: "Tarjeta" }).success, false);
    assert.equal(profilePatchSchema.safeParse({}).success, false);
  });
  it("alias y clave de duplicado", () => {
    assert.equal(labelOrDefault("   "), "Dirección");
    assert.equal(labelOrDefault("  Casa   de  mamá "), "Casa de mamá");
    assert.equal(addressKey({ ...FORM, floor: "", between: "x", notes: "y" }), addressKey({ street: " PIEDRAS", number: "1841", floor: "", between: "", locality: "lanús", notes: "" }));
  });
});

describe("dirección del local → formulario", () => {
  it("separa calle, altura, piso y localidad", () => {
    assert.deepEqual(guessAddressForm("Piedras 1841, 3 B, Lanús", "Banfield"), { street: "Piedras", number: "1841", floor: "3 B", between: "", locality: "Lanús", notes: "" });
  });
  it("sin localidad usa la de por defecto", () => {
    assert.deepEqual(guessAddressForm("25 de Mayo 330", "Lanús"), { street: "25 de Mayo", number: "330", floor: "", between: "", locality: "Lanús", notes: "" });
  });
  it("un texto sin altura queda en la calle", () => {
    assert.equal(guessAddressForm("Frente a la plaza", "Lanús").street, "Frente a la plaza");
  });
});
