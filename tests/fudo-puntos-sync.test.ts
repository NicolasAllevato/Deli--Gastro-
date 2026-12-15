import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { creditFudoSalePoints, loadVerifiedAccounts, isMissingVerifiedSchema } = await import("../workers/fudo-gateway/src/sales-points.ts");

let db: ReturnType<typeof createTestDb>;
const env = () => ({ DB: db });
const VERIFIED = "2026-12-10T12:00:00.000Z";

function seed() {
  db = createTestDb();
  db.raw.exec(`
    INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-ana', 'ana@x.test', 'cliente', 'x', 'x');
    INSERT INTO clients (id, name, user_id, phone_verified_at) VALUES ('acc', 'Ana', 'u-ana', '${VERIFIED}');
    INSERT INTO clients (id, name) VALUES ('ficha', 'Ficha suelta');
    INSERT INTO categories (id, name, points_per_100) VALUES ('cat', 'Pizzas', 1);
    INSERT INTO products (id, name, price_cents, category_id) VALUES ('p1', 'Muzza', 100000, 'cat');
  `);
}

function addOrder(id: string, fudoId: number, over: Record<string, unknown> = {}) {
  const o = { client_id: "acc", status: "Finalizados", total_cents: 500000, created_at: "2026-12-12T20:00:00.000Z", fudo_source: "local", fudo_payment: "Efectivo", channel: "fudo", ...over };
  db.raw
    .prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, created_at, channel, fudo_order_id, fudo_source, fudo_payment) VALUES (?, ?, ?, '1x Muzza', ?, ?, ?, ?, ?, ?)")
    .run(id, o.client_id as string, o.status as string, o.total_cents as number, o.created_at as string, o.channel as string, fudoId, o.fudo_source as string, o.fudo_payment as string);
}
const addLine = (orderId: string, price: number, qty = 1, productId: string | null = "p1") =>
  db.raw.prepare("INSERT INTO order_items (id, order_id, product_id, name, qty, unit_price_cents) VALUES (?, ?, ?, 'x', ?, ?)").run(crypto.randomUUID(), orderId, productId, qty, price);

const points = (id = "acc") => ({ ...(db.raw.prepare("SELECT total_points AS p, tier FROM clients WHERE id = ?").get(id) as { p: number; tier: string }) });
const ledger = (orderId: string) =>
  (db.raw.prepare("SELECT delta, idempotency_key AS k FROM points_ledger WHERE order_id = ? ORDER BY created_at, rowid").all(orderId) as Array<{ delta: number; k: string }>).map((r) => ({ ...r }));

describe("acreditar puntos de ventas de Fudo (sync)", () => {
  beforeEach(seed);

  it("acredita a la cuenta verificada con la clave earn:<id>, por producto/categoría, y recalcula el nivel", async () => {
    addOrder("o1", 1001, { total_cents: 5000000 }); // $50.000
    addLine("o1", 5000000, 1); // categoría a 1 punto cada $100 → 500
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 1, reversed: 0 });
    assert.deepEqual(ledger("o1"), [{ delta: 500, k: "earn:o1" }]);
    assert.deepEqual(points(), { p: 500, tier: "Platino" });
  });

  it("sin platos usa la tasa global (0.5 por defecto)", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    assert.deepEqual(ledger("o1"), [{ delta: 25, k: "earn:o1" }]);
  });

  it("un descuento y un envío no inflan los puntos", async () => {
    addOrder("o1", 1001, { total_cents: 200000 }); // se cobró $2.000 por $5.000 de líneas
    addLine("o1", 400000, 1); // plato de $4.000 a 1 punto/$100 serían 40
    addLine("o1", 100000, 1, null); // envío sin plato mapeado: no suma
    await creditFudoSalePoints(env(), [1001]);
    // Todo se achica a lo cobrado (2000/5000): el plato queda en $1.600 → 16 puntos, nunca los 40 del precio de lista.
    assert.equal(ledger("o1")[0]!.delta, 16);
  });

  it("es idempotente: la corrida siguiente no vuelve a sumar", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
    assert.equal(points().p, 25);
  });

  it("no suma a una ficha sin cuenta, a una cuenta sin verificar, ni a una venta anterior a la verificación", async () => {
    addOrder("o-ficha", 1, { client_id: "ficha" });
    db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-b', 'b@x.test', 'cliente', 'x', 'x');
      INSERT INTO clients (id, name, user_id) VALUES ('sin-verificar', 'Beto', 'u-b')`);
    addOrder("o-beto", 2, { client_id: "sin-verificar" });
    addOrder("o-vieja", 3, { created_at: "2026-12-09T20:00:00.000Z" });
    assert.deepEqual(await creditFudoSalePoints(env(), [1, 2, 3]), { awarded: 0, reversed: 0 });
    assert.equal((db.raw.prepare("SELECT count(*) AS n FROM points_ledger").get() as { n: number }).n, 0);
  });

  it("no suma PedidosYa/Rappi/Morfy, ni ventas abiertas, ni de otro canal (los pedidos propios no se cuentan dos veces)", async () => {
    addOrder("o-peya", 1, { fudo_source: "pedidosya" });
    addOrder("o-rappi", 2, { fudo_source: null, fudo_payment: "Efectivo Rappi" });
    addOrder("o-abierta", 3, { status: "En Camino" });
    addOrder("o-web", 4, { channel: "web" });
    assert.deepEqual(await creditFudoSalePoints(env(), [1, 2, 3, 4]), { awarded: 0, reversed: 0 });
  });

  it("un pedido que ya tenía una acreditación vieja (sin clave) no suma de nuevo", async () => {
    addOrder("o1", 1001);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, order_id, delta, description) VALUES ('l0', 'acc', 'o1', 30, 'viejo')").run();
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
    assert.equal(points().p, 30);
  });

  it("si el asiento falla, lanza y la corrida siguiente lo reintenta", async () => {
    addOrder("o1", 1001);
    let fail = true;
    const flaky = {
      ...db,
      prepare: (sql: string) => {
        if (fail && /INSERT INTO "?points_ledger"?/i.test(sql)) throw new Error("D1 caído");
        return db.prepare(sql);
      },
    };
    await assert.rejects(() => creditFudoSalePoints({ DB: flaky as never }, [1001]), /error de base de datos/);
    assert.equal(points().p, 0);
    fail = false;
    assert.deepEqual(await creditFudoSalePoints({ DB: flaky as never }, [1001]), { awarded: 1, reversed: 0 });
    assert.equal(points().p, 25);
  });

  it("respeta el tope de asientos por corrida y deja el resto para la siguiente", async () => {
    for (let i = 1; i <= 3; i++) addOrder(`o${i}`, 1000 + i);
    assert.equal((await creditFudoSalePoints(env(), [1001, 1002, 1003], 2)).awarded, 2);
    assert.equal((await creditFudoSalePoints(env(), [1001, 1002, 1003], 2)).awarded, 1);
    assert.equal(points().p, 75);
  });
});

describe("reversa de puntos al anular la venta", () => {
  beforeEach(seed);
  const cancel = (id: string) => db.raw.prepare("UPDATE orders SET status = 'Cancelado' WHERE id = ?").run(id);

  it("un pedido acreditado que pasa a Cancelado descuenta lo ganado una sola vez (earn-reversa:<id>)", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    cancel("o1");
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 1 });
    assert.deepEqual(ledger("o1"), [{ delta: 25, k: "earn:o1" }, { delta: -25, k: "earn-reversa:o1" }]);
    assert.equal(points().p, 0);
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
  });

  it("no deja el saldo negativo: descuenta hasta lo disponible", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('canje', 'acc', -10, 'Canje')").run();
    cancel("o1");
    await creditFudoSalePoints(env(), [1001]);
    assert.equal(points().p, 0);
    assert.equal(ledger("o1").find((r) => r.k === "earn-reversa:o1")!.delta, -15);
  });

  it("reversa topada: deja constancia en audit_log sin datos personales", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('canje', 'acc', -10, 'Canje')").run();
    cancel("o1");
    await creditFudoSalePoints(env(), [1001]);
    const rows = db.raw.prepare("SELECT action, detail FROM audit_log WHERE action = 'puntos.reversa_incompleta'").all() as Array<{ action: string; detail: string }>;
    assert.equal(rows.length, 1);
    assert.deepEqual(JSON.parse(rows[0]!.detail), { orderId: "o1", ganado: 25, descontado: 15, faltante: 10 });
  });

  it("saldo en 0: constancia una sola vez aunque el sync reintente", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('canje', 'acc', -25, 'Canje')").run();
    cancel("o1");
    await creditFudoSalePoints(env(), [1001]);
    await creditFudoSalePoints(env(), [1001]);
    const n = db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'puntos.reversa_incompleta'").get() as { n: number };
    assert.equal(n.n, 1);
  });

  it("con saldo en 0 no inventa un asiento", async () => {
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('canje', 'acc', -25, 'Canje')").run();
    cancel("o1");
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
    assert.equal(ledger("o1").length, 1);
  });

  it("un pedido anulado que nunca sumó no genera nada", async () => {
    addOrder("o1", 1001, { status: "Cancelado" });
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
    assert.equal(ledger("o1").length, 0);
  });

  it("si Fudo lo reabre y lo cierra de nuevo, el pedido sigue Cancelado (el plan no sale de un estado final) y no suma otra vez", async () => {
    const { nextStatus } = await import("../workers/fudo-gateway/src/sales.ts");
    assert.equal(nextStatus("Cancelado", "Finalizados"), "Cancelado");
    addOrder("o1", 1001);
    await creditFudoSalePoints(env(), [1001]);
    cancel("o1");
    await creditFudoSalePoints(env(), [1001]);
    // Aun forzando el estado a Finalizados a mano, la clave earn:<id> ya existe: no se acredita dos veces.
    db.raw.prepare("UPDATE orders SET status = 'Finalizados' WHERE id = 'o1'").run();
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
    assert.equal(points().p, 0);
  });
});

describe("B4: solo la falta de la columna se tolera", () => {
  beforeEach(seed);

  it("con la columna: devuelve las cuentas verificadas", async () => {
    const rows = await loadVerifiedAccounts(env());
    assert.deepEqual(rows.map((r) => r.id), ["acc"]);
  });

  it("sin la migración 0046 (columna ausente): sin cuentas verificadas, y no se acredita ni revienta", async () => {
    db.raw.exec("DROP INDEX clients_phone_verified_uidx; ALTER TABLE clients DROP COLUMN phone_verified_at;");
    assert.deepEqual(await loadVerifiedAccounts(env()), []);
    addOrder("o1", 1001);
    assert.deepEqual(await creditFudoSalePoints(env(), [1001]), { awarded: 0, reversed: 0 });
  });

  it("cualquier otro error se propaga: no se asume «sin cuentas verificadas»", async () => {
    const broken = { ...db, prepare: () => { throw new Error("D1_ERROR: database is locked"); } };
    await assert.rejects(() => loadVerifiedAccounts({ DB: broken as never }), /error de base de datos/);
  });

  it("isMissingVerifiedSchema reconoce la columna ausente y nada más", () => {
    assert.equal(isMissingVerifiedSchema(new Error("D1 clients 42703: columna desconocida clients.phone_verified_at")), true);
    assert.equal(isMissingVerifiedSchema(new Error("no such column: phone_verified_at")), true);
    assert.equal(isMissingVerifiedSchema(new Error("database is locked")), false);
    assert.equal(isMissingVerifiedSchema(new Error("no such column: otra")), false);
  });
});
