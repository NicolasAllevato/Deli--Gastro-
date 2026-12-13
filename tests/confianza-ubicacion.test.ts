/**
 * Confianza de la ubicación (migración 0044): reglas puras, migración sobre una base con datos, direcciones guardadas, pedido con y
 * sin Mercado Pago, y el aviso «Ubicación sin confirmar» que ve el local.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import * as addr from "../src/lib/data/client-addresses.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";
import type { PaymentGateway } from "../src/lib/payments/gateway.ts";

const {
  cleanMapLabel, readableMapLabel, needsAddressConfirmation, hasUnconfirmedAddress, showUnconfirmedNotice, unconfirmedDetail,
  unconfirmedOrderColumns, mapPointUrl, MAP_LABEL_MAX,
} = await import("../src/lib/address-confidence.ts");
const { createDeliveryOrder, prepareDeliveryOrder, placeOrder } = await import("../src/lib/orders-create.ts");
const { startOnlinePayment, settlePayment } = await import("../src/lib/payments/intents.ts");
const { enrichOrders, listOrders } = await import("../src/lib/orders-server.ts");
const { resolveOrderAddress } = await import("../src/lib/client-order-address.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");
const { CLIENT_ORDER_FIELDS, CLIENT_ORDER_D1_COLUMNS } = await import("../src/lib/data/client-order-fields.ts");

const FORM = { street: "Piedras", number: "1841", floor: "", between: "", locality: "Lanús", notes: "" };
const CASA = SAMPLE_ADDRESSES[0]!;
const DUDOSA = { verified: false, mapLabel: "Piedras 1800, Lanús Este, Buenos Aires, Argentina" } as const;

describe("reglas puras", () => {
  it("la etiqueta del mapa sale como texto plano y acotada", () => {
    assert.equal(cleanMapLabel("  <b>Piedras</b>\n 1841  "), "b Piedras /b 1841");
    assert.equal(cleanMapLabel("x".repeat(500)).length, MAP_LABEL_MAX);
    assert.equal(cleanMapLabel(42), "");
    const once = cleanMapLabel(`  <script>${"y ".repeat(300)}`);
    assert.equal(cleanMapLabel(once), once);
  });
  it("la etiqueta legible no lleva país ni código postal", () => {
    assert.equal(readableMapLabel("Piedras 1841, Lanús, B1824, Buenos Aires, Argentina"), "Piedras 1841, Lanús, Buenos Aires");
    assert.equal(readableMapLabel("a, b, c, d, e, f"), "a, b, c, d");
    assert.equal(readableMapLabel(null), "");
  });
  it("un alta siempre pide confirmar; una edición solo si cambia calle, altura, localidad o punto", () => {
    const saved = { form: FORM, lat: -34.7, lng: -58.39 };
    assert.equal(needsAddressConfirmation(null, saved), true);
    assert.equal(needsAddressConfirmation(saved, { form: { ...FORM, floor: "3B", between: "A y B", notes: "timbre" }, lat: -34.7, lng: -58.39 }), false);
    assert.equal(needsAddressConfirmation(saved, { form: { ...FORM, number: "1842" }, lat: -34.7, lng: -58.39 }), true);
    assert.equal(needsAddressConfirmation(saved, { form: { ...FORM, locality: "Banfield" }, lat: -34.7, lng: -58.39 }), true);
    assert.equal(needsAddressConfirmation(saved, { form: FORM, lat: -34.71, lng: -58.39 }), true);
    assert.equal(needsAddressConfirmation(saved, { form: { ...FORM, street: " PIEDRAS " }, lat: -34.7, lng: -58.39 }), false);
  });
  it("el aviso solo sale con un false explícito y en un pedido abierto", () => {
    assert.equal(hasUnconfirmedAddress({ address_verified: false }), true);
    assert.equal(hasUnconfirmedAddress({ address_verified: 0 }), true);
    for (const v of [true, 1, null, undefined]) assert.equal(hasUnconfirmedAddress({ address_verified: v }), false);
    for (const status of ["Recibidos", "En Preparación", "En Camino"]) assert.equal(showUnconfirmedNotice({ status, address_verified: false }), true, status);
    for (const status of ["Finalizados", "Cancelado"]) assert.equal(showUnconfirmedNotice({ status, address_verified: false }), false, status);
    assert.equal(showUnconfirmedNotice({ status: "Recibidos", address_verified: null }), false);
  });
  it("el detalle y el enlace al mapa", () => {
    assert.equal(unconfirmedDetail("Piedras 1800, Lanús, Argentina"), "Ubicación sin confirmar. En el mapa: Piedras 1800, Lanús");
    assert.equal(unconfirmedDetail(null), "Ubicación sin confirmar");
    assert.equal(mapPointUrl(-34.7, -58.39), "https://www.google.com/maps/search/?api=1&query=-34.7%2C-58.39");
  });
  it("solo se escriben columnas cuando la ubicación quedó sin confirmar", () => {
    assert.deepEqual(unconfirmedOrderColumns(undefined), {});
    assert.deepEqual(unconfirmedOrderColumns({ verified: true, mapLabel: "x" }), {});
    assert.deepEqual(unconfirmedOrderColumns({ verified: false, mapLabel: " <i>Lanús</i> " }), { address_verified: false, address_map_label: "i Lanús /i" });
    assert.deepEqual(unconfirmedOrderColumns({ verified: false, mapLabel: "" }), { address_verified: false, address_map_label: null });
  });
});

describe("migración 0044 sobre una base con datos", () => {
  const SQL = new URL("../d1/migrations/", import.meta.url);
  const files = readdirSync(SQL).filter((f) => f.endsWith(".sql")).sort();
  const build = (): DatabaseSync => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec(readFileSync(new URL("../d1/schema/0001_inicial.sql", import.meta.url), "utf8"));
    for (const f of files.filter((n) => !n.startsWith("0044"))) raw.exec(readFileSync(new URL(f, SQL), "utf8"));
    return raw;
  };
  it("conserva los datos y deja las columnas nuevas en NULL (no se sabe)", () => {
    const raw = build();
    seed({ raw });
    raw.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng, is_default) VALUES ('a1','c-ana','Casa','s','1','l','s 1',-34,-58,1)").run();
    const before = raw.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number };
    raw.exec(readFileSync(new URL(files.find((f) => f.startsWith("0044"))!, SQL), "utf8"));
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n, before.n);
    assert.deepEqual({ ...(raw.prepare("SELECT verified, map_label FROM client_addresses WHERE id = 'a1'").get() as object) }, { verified: null, map_label: null });
    assert.deepEqual({ ...(raw.prepare("SELECT address_verified, address_map_label FROM orders WHERE id = 'o-ana-1'").get() as object) }, { address_verified: null, address_map_label: null });
  });
  it("la base solo admite 0, 1 o NULL y etiquetas de hasta 200", () => {
    const raw = build();
    raw.exec(readFileSync(new URL(files.find((f) => f.startsWith("0044"))!, SQL), "utf8"));
    seed({ raw });
    assert.throws(() => raw.prepare("UPDATE orders SET address_verified = 2 WHERE id = 'o-ana-1'").run());
    assert.throws(() => raw.prepare("UPDATE orders SET address_map_label = ? WHERE id = 'o-ana-1'").run("x".repeat(201)));
    raw.prepare("UPDATE orders SET address_verified = 0, address_map_label = ? WHERE id = 'o-ana-1'").run("x".repeat(200));
  });
});

describe("direcciones guardadas", () => {
  const setup = () => {
    const db = createTestDb();
    seed(db);
    return db;
  };
  const row = (db: ReturnType<typeof createTestDb>, id: string) => db.raw.prepare("SELECT verified, map_label FROM client_addresses WHERE id = ?").get(id) as { verified: number | null; map_label: string | null };
  const create = async (db: ReturnType<typeof createTestDb>, over: Partial<addr.NewAddress> = {}) => {
    const r = await addr.createOwnAddress(db, actors.ana, { form: FORM, lat: -34.7, lng: -58.39, ...over });
    assert.ok(r.ok);
    return r.ok ? r.address : (undefined as never);
  };

  it("una verificada o de confianza desconocida queda NULL: no avisa", async () => {
    const db = setup();
    const a = await create(db, { confidence: { verified: true, mapLabel: "Piedras 1841, Lanús" } });
    assert.equal(a.verified, null);
    assert.equal(a.mapLabel, null);
    assert.deepEqual({ ...row(db, a.id) }, { verified: null, map_label: null });
    const b = await create(db, { form: { ...FORM, number: "9" } });
    assert.equal(b.verified, null);
  });
  it("una elegida entre candidatos queda sin verificar, con su etiqueta limpia", async () => {
    const db = setup();
    const a = await create(db, { confidence: { verified: false, mapLabel: `<b>${DUDOSA.mapLabel}</b>` } });
    assert.equal(a.verified, false);
    assert.equal(a.mapLabel, `b ${DUDOSA.mapLabel} /b`);
    assert.deepEqual({ ...row(db, a.id) }, { verified: 0, map_label: `b ${DUDOSA.mapLabel} /b` });
    assert.equal((await addr.listOwnAddresses(db, actors.ana))[0]!.verified, false);
  });
  it("editar solo el nombre o la principal conserva la confianza; cambiar el punto la reemplaza", async () => {
    const db = setup();
    const a = await create(db, { confidence: DUDOSA });
    await addr.updateOwnAddress(db, actors.ana, a.id, { label: "Trabajo" });
    assert.equal(row(db, a.id).verified, 0);
    const nueva = { form: { ...FORM, number: "1850" }, lat: -34.71, lng: -58.4 };
    const verificada = await addr.updateOwnAddress(db, actors.ana, a.id, { ...nueva, confidence: { verified: true, mapLabel: "Piedras 1850" } });
    assert.ok(verificada.ok);
    assert.deepEqual({ ...row(db, a.id) }, { verified: 1, map_label: null });
    await addr.updateOwnAddress(db, actors.ana, a.id, { ...nueva, form: { ...nueva.form, number: "1860" }, confidence: DUDOSA });
    assert.deepEqual({ ...row(db, a.id) }, { verified: 0, map_label: DUDOSA.mapLabel });
  });
  it("una dirección verificada que nunca tuvo datos no escribe las columnas al editarse", async () => {
    const db = setup();
    const a = await create(db);
    const r = await addr.updateOwnAddress(db, actors.ana, a.id, { form: { ...FORM, number: "1850" }, lat: -34.71, lng: -58.4, confidence: { verified: true, mapLabel: "x" } });
    assert.ok(r.ok);
    assert.deepEqual({ ...row(db, a.id) }, { verified: null, map_label: null });
  });
  it("sin la migración aplicada las direcciones se leen y se guardan como siempre", async () => {
    const db = setup();
    db.raw.exec("ALTER TABLE client_addresses DROP COLUMN verified; ALTER TABLE client_addresses DROP COLUMN map_label;");
    const a = await create(db, { confidence: { verified: true, mapLabel: "x" } });
    assert.equal(a.verified, null);
    const list = await addr.listOwnAddresses(db, actors.ana);
    assert.equal(list.length, 1);
    assert.equal((await addr.getOwnAddress(db, actors.ana, a.id))?.mapLabel, null);
    const edited = await addr.updateOwnAddress(db, actors.ana, a.id, { form: { ...FORM, number: "9" }, lat: -34.7, lng: -58.4, confidence: { verified: true, mapLabel: "x" } });
    assert.ok(edited.ok);
  });
  it("la baja de cuenta borra la etiqueta junto con la fila", async () => {
    const db = setup();
    const a = await create(db, { confidence: DUDOSA });
    db.raw.prepare("DELETE FROM client_addresses WHERE id = ?").run(a.id);
    assert.equal(row(db, a.id), undefined);
  });
});

describe("dirección del pedido", () => {
  const SAVED = { id: "a", label: "Casa", form: FORM, text: "Piedras 1841, Lanús", lat: -34.7, lng: -58.39, isDefault: true };
  const resolve = (saved: Record<string, unknown>) =>
    resolveOrderAddress(async () => ({ ...SAVED, ...saved }), { addressId: crypto.randomUUID(), address: undefined, addressForm: undefined, notes: undefined });
  it("con addressId la confianza sale de la base: sin verificar avisa, verificada o NULL no", async () => {
    const dudosa = await resolve({ verified: false, mapLabel: "Lugar X" });
    assert.ok(dudosa.ok);
    assert.deepEqual(dudosa.value.confidence, { verified: false, mapLabel: "Lugar X" });
    for (const verified of [true, null, undefined]) {
      const r = await resolve({ verified });
      assert.ok(r.ok);
      assert.equal(r.value.confidence, undefined);
    }
  });
});

describe("pedido", () => {
  const productId = (demo: DemoDb) => String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id);
  const base = (demo: DemoDb, extra: Record<string, unknown> = {}) => ({
    clientId: String(demo.store.clients[0]!.id),
    items: [{ productId: productId(demo), qty: 1 }],
    address: CASA,
    paymentMethod: "Efectivo" as const,
    channel: "web" as const,
    actor: "cliente",
    ...extra,
  });
  const gateway = (): PaymentGateway => ({
    name: "mercadopago",
    createCheckout: async (input) => ({ preferenceId: `pref-${input.intentId}`, url: `https://mp.test/${input.intentId}` }),
    fetchPayment: async () => { throw new Error("no se usa"); },
    findPayments: async () => [],
    refund: async () => undefined,
  });

  it("sin confirmar: el pedido guarda address_verified = false y la etiqueta", async () => {
    const demo = createDemoDb();
    const r = await createDeliveryOrder(demo.db, base(demo, { addressConfidence: { verified: false, mapLabel: DUDOSA.mapLabel } }));
    assert.ok(r.ok);
    const stored = demo.store.orders.find((o) => o.id === r.value.id)!;
    assert.equal(stored.address_verified, false);
    assert.equal(stored.address_map_label, DUDOSA.mapLabel);
  });
  it("verificado, de confianza desconocida o retiro: no se escribe ninguna columna", async () => {
    const demo = createDemoDb();
    for (const extra of [{ addressConfidence: { verified: true, mapLabel: "x" } }, {}, { fulfillment: "pickup", address: null, addressConfidence: DUDOSA }]) {
      const r = await createDeliveryOrder(demo.db, base(demo, extra));
      assert.ok(r.ok);
      const stored = demo.store.orders.find((o) => o.id === r.value.id)!;
      assert.ok(!("address_verified" in stored), JSON.stringify(extra));
      assert.ok(!("address_map_label" in stored));
    }
  });
  it("con Mercado Pago pasa por el snapshot hasta el pedido", async () => {
    const demo = createDemoDb();
    const started = await startOnlinePayment(demo.db, gateway(), base(demo, { paymentMethod: "Mercado Pago", addressConfidence: { verified: false, mapLabel: DUDOSA.mapLabel } }));
    assert.ok(started.ok);
    const intent = demo.store.payment_intents.find((i) => i.id === started.value.intentId)!;
    const snapshot = typeof intent.snapshot === "string" ? JSON.parse(intent.snapshot) : intent.snapshot;
    assert.deepEqual(snapshot.addressConfidence, { verified: false, mapLabel: DUDOSA.mapLabel });
    const settled = await settlePayment(demo.db, gateway(), started.value.intentId!, { id: 7001, status: "approved", transaction_amount: started.value.total, currency_id: "ARS", external_reference: started.value.intentId });
    assert.ok(settled.ok);
    assert.equal(settled.value.kind, "order_created");
    const stored = demo.store.orders.find((o) => o.id === (settled.value.kind === "order_created" ? settled.value.order.id : ""));
    assert.ok(stored);
    assert.equal(stored.address_verified, false);
    assert.equal(stored.address_map_label, DUDOSA.mapLabel);
  });
  it("con Mercado Pago y ubicación verificada el snapshot no lleva la confianza", async () => {
    const demo = createDemoDb();
    const prepared = await prepareDeliveryOrder(demo.db, base(demo, { paymentMethod: "Mercado Pago", addressConfidence: { verified: true, mapLabel: "x" } }));
    assert.ok(prepared.ok);
    assert.equal(prepared.value.addressConfidence, undefined);
    const placed = await placeOrder(demo.db, JSON.parse(JSON.stringify(prepared.value)));
    assert.ok(placed.ok);
    assert.ok(!("address_verified" in demo.store.orders.find((o) => o.id === placed.value.id)!));
  });
  it("el local lo ve en el pedido enriquecido; el cliente no lo recibe", async () => {
    const demo = createDemoDb();
    const r = await createDeliveryOrder(demo.db, base(demo, { addressConfidence: { verified: false, mapLabel: "<i>Lugar</i> de prueba" } }));
    assert.ok(r.ok);
    const [enriched] = await enrichOrders(demo.db, [demo.store.orders.find((o) => o.id === r.value.id)! as never]);
    assert.equal(enriched!.address_verified, false);
    assert.equal(enriched!.address_map_label, "i Lugar /i de prueba");
    assert.ok(!CLIENT_ORDER_FIELDS.includes("address_verified" as never));
    assert.ok(!CLIENT_ORDER_FIELDS.includes("address_map_label" as never));
    assert.ok(!CLIENT_ORDER_D1_COLUMNS.includes("address_verified"));
    const all = await listOrders(demo.db, {});
    assert.ok(all.some((o) => o.address_verified === false));
    assert.ok(all.every((o) => o.address_verified === null || o.address_verified === false));
  });
  it("el pedido sembrado de la demo sale sin confirmar y solo el abierto avisa", async () => {
    const demo = createDemoDb();
    const orders = await listOrders(demo.db, {});
    const sin = orders.filter((o) => o.address_verified === false);
    assert.ok(sin.length >= 2);
    assert.ok(sin.some((o) => showUnconfirmedNotice(o)));
    assert.ok(sin.some((o) => o.status === "Finalizados" && !showUnconfirmedNotice(o)));
  });
});

describe("D1 sin la migración", () => {
  const plan = (p: Partial<Plan> & { table: string }): Plan => ({
    action: "select", columns: "*", filters: [], order: [], limit: null, payload: null, onConflict: "",
    returning: false, count: false, head: false, single: "none", ...p,
  });
  const row = { id: "o-nuevo", client_id: "c-ana", status: "Recibidos", items_desc: "1x Pizza", total: 100, delivery_fee: 0 };
  it("un pedido normal se inserta aunque las columnas no existan; el sin confirmar las usa cuando existen", async () => {
    const db = createTestDb();
    seed(db);
    const sin = createTestDb();
    seed(sin);
    sin.raw.exec("ALTER TABLE orders DROP COLUMN address_verified; ALTER TABLE orders DROP COLUMN address_map_label;");
    const normal = await executeD1Plan(sin, actors.system, plan({ table: "orders", action: "insert", payload: row, returning: true, single: "single" }));
    assert.equal(normal.error, null);
    const flagged = await executeD1Plan(db, actors.system, plan({ table: "orders", action: "insert", payload: { ...row, ...unconfirmedOrderColumns({ verified: false, mapLabel: "Lugar" }) }, returning: true, single: "single" }));
    assert.equal(flagged.error, null);
    const read = await executeD1Plan(db, actors.system, plan({ table: "orders", filters: [{ op: "eq", column: "id", value: "o-nuevo" }], single: "single" }));
    const data = read.data as Record<string, unknown>;
    assert.equal(data.address_verified, false);
    assert.equal(data.address_map_label, "Lugar");
    const sinMigracion = await executeD1Plan(sin, actors.system, plan({ table: "orders", filters: [{ op: "eq", column: "id", value: "o-nuevo" }], single: "single" }));
    assert.equal((sinMigracion.data as Record<string, unknown>).address_verified, undefined);
  });
});
