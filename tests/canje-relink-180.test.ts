/** Más de 180 días sin movimientos: los puntos no se consultan ni se canjean por WhatsApp hasta vincular de nuevo. */
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { callBot } from "./helpers/bot-call.ts";
import type { DemoDb } from "./helpers/demo-db.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { RELINK_AFTER_DAYS } = await import("../src/lib/agent/points-account.ts");
const { expireStaleLink } = await import("../src/lib/data/client-link.ts");
const { newDemo, call, quoteBody, confirmBody, draftOf } = callBot;

const CONV = "11111111-1111-4111-8111-111111111111";
// El reloj de las pruebas del bot es 2026-10-20: el corte queda en 2026-04-23.
const OLD = "2026-03-01T00:00:00.000Z";
const RECENT = "2026-08-01T00:00:00.000Z";
const client = (demo: DemoDb) => demo.store.clients[0]!;

/** Sofía vinculada hace tiempo y sin ningún movimiento (se vacían sus pedidos y asientos). */
function stale(verifiedAt = OLD): DemoDb {
  const demo = newDemo();
  Object.assign(client(demo), { phone_verified_at: verifiedAt });
  demo.store.wa_conversations[0]!.client_id = client(demo).id;
  demo.store.orders = demo.store.orders.filter((o) => o.client_id !== client(demo).id);
  demo.store.points_ledger = demo.store.points_ledger.filter((l) => l.client_id !== client(demo).id);
  return demo;
}
const addOrder = (demo: DemoDb, status: string, createdAt: string) =>
  demo.store.orders.push({ id: crypto.randomUUID(), client_id: client(demo).id, status, created_at: createdAt });
const addLedger = (demo: DemoDb, delta: number, createdAt: string) =>
  demo.store.points_ledger.push({ id: crypto.randomUUID(), client_id: client(demo).id, order_id: null, delta, description: "x", created_at: createdAt });
const points = (demo: DemoDb, deps = {}) => call(demo, "points", { conversationId: CONV, inboundWamid: "w3" }, deps);

describe("vencimiento de la vinculación (180 días)", () => {
  // El corte de 180 días usa la hora del sistema: sin fijarla, las fechas de abajo vencen solas con el paso del tiempo.
  before(() => mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-20T15:00:00.000Z") }));
  after(() => mock.timers.reset());

  it("el plazo es de 180 días", () => assert.equal(RELINK_AFTER_DAYS, 180));

  it("sin movimientos desde antes del corte: relink_required (403) y se desvincula con la cuenta y la vinculación leída", async () => {
    const demo = stale();
    const calls: unknown[][] = [];
    const res = await points(demo, { linkAccount: { ask: async () => ({ kind: "", reply: "" }), answer: async () => ({ kind: "" }), unlink: async () => ({ kind: "", reply: "" }), expire: async (...a: string[]) => (calls.push(a), { ok: true }) } });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "relink_required");
    assert.deepEqual(calls, [[client(demo).id, OLD]]);
  });

  it("vinculación reciente: no se consulta nada más y se habilita", async () => {
    assert.equal((await points(stale(RECENT))).status, 200);
  });

  it("un pedido no cancelado reciente alcanza", async () => {
    const demo = stale();
    addOrder(demo, "Finalizados", "2026-07-01T00:00:00.000Z");
    assert.equal((await points(demo)).status, 200);
  });

  it("un pedido cancelado o anterior al corte no cuenta", async () => {
    const demo = stale();
    addOrder(demo, "Cancelado", "2026-09-01T00:00:00.000Z");
    addOrder(demo, "Finalizados", "2026-02-01T00:00:00.000Z");
    assert.equal((await points(demo)).body.code, "relink_required");
  });

  it("una acreditación reciente (compra de Fudo en otra ficha) alcanza; un débito no", async () => {
    const demo = stale();
    addLedger(demo, -150, "2026-08-01T00:00:00.000Z");
    assert.equal((await points(demo)).body.code, "relink_required");
    addLedger(demo, 40, "2026-08-02T00:00:00.000Z");
    assert.equal((await points(demo)).status, 200);
  });

  it("hay que tener continuidad: un hueco de más de 180 días desde la vinculación no se tapa con un pedido nuevo", async () => {
    // Vinculada hace 400 días, último pedido hace 200 y otro hoy (un número reasignado que pide por WhatsApp).
    const demo = stale("2025-09-16T00:00:00.000Z");
    addOrder(demo, "Finalizados", "2026-04-03T00:00:00.000Z");
    addOrder(demo, "Finalizados", "2026-10-19T00:00:00.000Z");
    assert.equal((await points(demo)).body.code, "relink_required");
  });

  it("pedidos cada 100 días desde una vinculación vieja: sigue habilitada", async () => {
    const demo = stale("2025-09-16T00:00:00.000Z");
    for (const at of ["2025-12-25", "2026-04-04", "2026-07-13"]) addOrder(demo, "Finalizados", `${at}T00:00:00.000Z`);
    assert.equal((await points(demo)).status, 200);
  });

  it("si la lectura viene truncada falla cerrado", async () => {
    const demo = stale("2025-09-16T00:00:00.000Z");
    for (let i = 0; i < 2000; i++) addLedger(demo, 1, "2026-01-01T00:00:00.000Z");
    assert.equal((await points(demo)).body.code, "points_unavailable");
  });

  it("si una lectura falla no habilita ni desvincula: points_unavailable", async () => {
    const demo = stale();
    const broken = new Proxy(demo.db, {
      get: (target, prop, receiver) =>
        prop === "from"
          ? (table: string) => {
              if (table !== "orders") return (target as never as { from: (t: string) => unknown }).from(table);
              const chain: unknown = new Proxy({}, { get: (_t, p) => (p === "then" ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: "boom" } }) : () => chain) });
              return chain;
            }
          : Reflect.get(target, prop, receiver),
    });
    let expired = false;
    const res = await call({ ...demo, db: broken } as DemoDb, "points", { conversationId: CONV, inboundWamid: "w3" }, {
      linkAccount: { ask: async () => ({ kind: "", reply: "" }), answer: async () => ({ kind: "" }), unlink: async () => ({ kind: "", reply: "" }), expire: async () => ((expired = true), { ok: true }) },
    });
    assert.equal(res.body.code, "points_unavailable");
    assert.equal(expired, false);
  });

  it("cotizar con canje y confirmar devuelven relink_required y no guardan nada", async () => {
    const demo = stale();
    const quote = await call(demo, "quote", quoteBody(demo, { reward_id: "descuento" }));
    assert.equal(quote.status, 403);
    assert.equal(quote.body.code, "relink_required");
    assert.equal(draftOf(demo), undefined);
    assert.equal(JSON.stringify(quote.body).includes(String(client(demo).id)), false);
  });

  it("al confirmar, si venció entre la cotización y la confirmación, no crea el pedido", async () => {
    const demo = stale(RECENT);
    assert.equal((await call(demo, "quote", quoteBody(demo, { reward_id: "descuento" }))).status, 200);
    client(demo).phone_verified_at = OLD;
    const before = demo.store.orders.length;
    const res = await call(demo, "confirm", confirmBody({ payment_method: "Efectivo" }));
    assert.equal(res.body.code, "relink_required");
    assert.equal(demo.store.orders.length, before);
  });

  it("si la desvinculación falla igual responde relink_required y registra el error sin datos personales", async () => {
    const demo = stale();
    const logs: Record<string, unknown>[] = [];
    const res = await points(demo, {
      log: (e: Record<string, unknown>) => logs.push(e),
      linkAccount: { ask: async () => ({ kind: "", reply: "" }), answer: async () => ({ kind: "" }), unlink: async () => ({ kind: "", reply: "" }), expire: async () => { throw new Error(`falló ${client(demo).id}`); } },
    });
    assert.equal(res.body.code, "relink_required");
    assert.deepEqual(logs.filter((e) => e.event === "relink_expire_failed"), [{ event: "relink_expire_failed", reason: "Error" }]);
  });
});

describe("expireStaleLink (D1)", () => {
  function seed() {
    const db = createTestDb();
    db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u1', 'a@x.com', 'cliente', 'Ana', 'x', 'x')`);
    db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, total_points, phone_verified_at) VALUES ('c1', 'u1', 'Ana', '5491155551234', '1155551234', 90, '${OLD}')`);
    db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '5491155551234', 'c1')`);
    return db;
  }
  const row = (db: ReturnType<typeof createTestDb>) => db.raw.prepare("SELECT phone_verified_at AS v, total_points AS p FROM clients WHERE id = 'c1'").get() as { v: string | null; p: number };

  it("desvincula, deja los puntos y audita con via vencimiento", async () => {
    const db = seed();
    assert.deepEqual(await expireStaleLink(db, "c1", OLD), { ok: true });
    assert.deepEqual({ ...row(db) }, { v: null, p: 90 });
    assert.equal((db.raw.prepare("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").get() as { c: string | null }).c, null);
    const audit = db.raw.prepare("SELECT detail FROM audit_log WHERE action = 'cliente.desvinculo_whatsapp'").get() as { detail: string };
    assert.equal(JSON.parse(audit.detail).via, "vencimiento");
  });

  it("si la vinculación cambió desde la lectura, no pisa la nueva", async () => {
    const db = seed();
    db.raw.exec(`UPDATE clients SET phone_verified_at = '2026-10-19T00:00:00.000Z' WHERE id = 'c1'`);
    await assert.rejects(expireStaleLink(db, "c1", OLD));
    assert.equal(row(db).v, "2026-10-19T00:00:00.000Z");
    assert.equal((db.raw.prepare("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").get() as { c: string | null }).c, "c1");
  });
});
