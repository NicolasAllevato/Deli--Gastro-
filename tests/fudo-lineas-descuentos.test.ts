import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import "./helpers/alias.ts";

const { computeSaleDiscount, parseFudoDiscounts } = await import("../workers/fudo-gateway/src/discounts.ts");
const { ordersNeedingLines } = await import("../workers/fudo-gateway/src/line-repair.ts");
const { linesDiffer, ordersNeedingRefresh } = await import("../workers/fudo-gateway/src/line-refresh.ts");
const { parseFudoSales, planSalesImport, uniqueSalesById } = await import("../workers/fudo-gateway/src/sales.ts");
const { syncSales } = await import("../workers/fudo-gateway/src/sales-sync.ts");

type Item = import("../workers/fudo-gateway/src/sales.ts").FudoItem;
const item = (id: number, price: number, over: Partial<Item> = {}): Item => ({ id, productId: 10, quantity: 1, price, canceled: false, comment: null, ...over });
const disc = (over: Partial<ReturnType<typeof parseFudoDiscounts> extends Map<number, infer D> ? D : never> = {}) => ({
  id: 1, amount: 0, percentage: null, maxAmount: null, canceled: false, itemId: null, templateName: null, ...over,
});

describe("computeSaleDiscount", () => {
  const items = [item(1, 9600), item(2, 8000), item(3, 3600)];

  it("porcentaje sobre los ítems: 20 % de 21200 = 4240", () => {
    assert.deepEqual(computeSaleDiscount(items, [disc({ percentage: 20 })]), { discount: 4240, label: "20 %" });
  });

  it("monto fijo: sin etiqueta", () => {
    assert.deepEqual(computeSaleDiscount([item(1, 25600)], [disc({ amount: 6475 })]), { discount: 6475, label: null });
  });

  it("si Fudo ya calculó el monto, gana el monto sobre el porcentaje", () => {
    assert.deepEqual(computeSaleDiscount([item(1, 21000)], [disc({ amount: 21000, percentage: 100 })]), { discount: 21000, label: "100 %" });
  });

  it("100 % y 99,99 % (con coma decimal)", () => {
    assert.equal(computeSaleDiscount([item(1, 25000)], [disc({ percentage: 100 })]).discount, 25000);
    assert.deepEqual(computeSaleDiscount([item(1, 25000)], [disc({ percentage: 99.99 })]), { discount: 24997.5, label: "99,99 %" });
  });

  it("un descuento anulado no cuenta", () => {
    assert.deepEqual(computeSaleDiscount(items, [disc({ percentage: 20, canceled: true })]), { discount: 0, label: null });
  });

  it("un ítem anulado no suma a la base", () => {
    const withCanceled = [...items, item(4, 5000, { canceled: true })];
    assert.equal(computeSaleDiscount(withCanceled, [disc({ percentage: 20 })]).discount, 4240);
  });

  it("descuento de un solo ítem: el porcentaje va sobre esa línea", () => {
    assert.equal(computeSaleDiscount(items, [disc({ percentage: 50, itemId: 2 })]).discount, 4000);
    assert.equal(computeSaleDiscount([item(1, 100), item(2, 100, { canceled: true })], [disc({ percentage: 50, itemId: 2 })]).discount, 0);
  });

  it("un descuento de un ítem inexistente o anulado es 0, también si es monto fijo", () => {
    assert.equal(computeSaleDiscount(items, [disc({ amount: 500, itemId: 99 })]).discount, 0);
    assert.equal(computeSaleDiscount([item(1, 100), item(2, 100, { canceled: true })], [disc({ amount: 50, itemId: 2 })]).discount, 0);
    assert.equal(computeSaleDiscount(items, [disc({ amount: 500, itemId: 2 })]).discount, 500);
  });

  it("respeta el tope maxAmount", () => {
    assert.equal(computeSaleDiscount(items, [disc({ percentage: 20, maxAmount: 1000 })]).discount, 1000);
  });

  it("varios descuentos se suman, con nombre de plantilla y etiquetas unidas", () => {
    const r = computeSaleDiscount(items, [disc({ id: 1, percentage: 10, templateName: "Promo" }), disc({ id: 2, amount: 500 }), disc({ id: 3, templateName: "Cupón", amount: 100 })]);
    assert.deepEqual(r, { discount: 2120 + 500 + 100, label: "Promo 10 % + Cupón" });
  });

  it("nunca más que la suma de los ítems y redondea a centavos", () => {
    assert.equal(computeSaleDiscount([item(1, 100)], [disc({ amount: 500 })]).discount, 100);
    assert.equal(computeSaleDiscount([item(1, 100.01)], [disc({ percentage: 33.333 })]).discount, 33.34);
  });

  it("la etiqueta no pasa de 80 caracteres", () => {
    const r = computeSaleDiscount(items, [disc({ percentage: 10, templateName: "x".repeat(200) })]);
    assert.equal(r.label?.length, 80);
  });
});

describe("parseFudoDiscounts", () => {
  it("lee el descuento con la relación al ítem y el nombre de la plantilla", () => {
    const included = [
      { type: "DiscountTemplate", id: "7", attributes: { name: " Promo finde " } },
      {
        type: "Discount", id: "5",
        attributes: { amount: 0, percentage: 20, maxAmount: null, canceled: false },
        relationships: { sale: { data: { id: "1", type: "Sale" } }, item: { data: { id: "9", type: "Item" } }, discountTemplate: { data: { id: "7", type: "DiscountTemplate" } } },
      },
    ];
    assert.deepEqual(parseFudoDiscounts(included).get(5), { id: 5, amount: 0, percentage: 20, maxAmount: null, canceled: false, itemId: 9, templateName: "Promo finde" });
  });
});

describe("linesDiffer", () => {
  const stored = (qty: number, unit: number, product: number | null = 10) => ({ qty, unit_price: unit, fudo_product_id: product });

  it("iguales: no hay diferencia (con tolerancia de redondeo del unitario)", () => {
    assert.equal(linesDiffer([item(1, 1000), item(2, 3001, { quantity: 2, productId: 11 })], [stored(1, 1000), stored(2, 1500.5, 11)]), false);
  });

  it("ítem agregado, anulado o cambiado por otro del mismo precio", () => {
    assert.equal(linesDiffer([item(1, 1000), item(2, 500)], [stored(1, 1000)]), true);
    assert.equal(linesDiffer([item(1, 1000), item(2, 500, { canceled: true })], [stored(1, 1000), stored(1, 500)]), true);
    assert.equal(linesDiffer([item(1, 1000, { productId: 12 })], [stored(1, 1000)]), true);
  });

  it("los ítems a $0 (gustos) no cuentan", () => {
    assert.equal(linesDiffer([item(1, 1000), item(2, 0, { productId: 99 })], [stored(1, 1000)]), false);
  });
});

describe("ordersNeedingRefresh", () => {
  const sale = (over: Record<string, unknown> = {}) => parseFudoSales({ data: [{ id: "1", attributes: { saleType: "TAKEAWAY", saleState: "CLOSED", total: 100, ...over }, relationships: { items: { data: [{ id: "1" }, { id: "2" }] } } }] })[0]!;
  const order = { id: "o1", fudo_order_id: 1, channel: "fudo", status: "Finalizados", fudo_sale_state: "CLOSED" };
  const stored = new Map([["o1", [{ qty: 1, unit_price: 100, fudo_product_id: 10 }]]]);
  const items = new Map([[1, item(1, 100)], [2, item(2, 50)]]);
  const run = (over: Partial<Parameters<typeof ordersNeedingRefresh>[0]> = {}) =>
    ordersNeedingRefresh({ existing: [order], sales: new Map([[1, sale()]]), itemsById: items, storedByOrder: stored, ...over });

  it("detecta el ítem agregado", () => {
    assert.equal(run().length, 1);
  });

  it("no refresca ventas anuladas, pedidos ajenos a Fudo, ventas sin ítems ni respuestas incompletas", () => {
    assert.equal(run({ sales: new Map([[1, sale({ saleState: "CANCELED" })]]) }).length, 0);
    assert.equal(run({ existing: [{ ...order, channel: "web" }] }).length, 0);
    assert.equal(run({ itemsById: new Map([[1, item(1, 100)]]) }).length, 0);
    const noItems = parseFudoSales({ data: [{ id: "1", attributes: { saleType: "TAKEAWAY", saleState: "CLOSED" }, relationships: { items: { data: [] } } }] })[0]!;
    assert.equal(run({ sales: new Map([[1, noItems]]) }).length, 0);
  });

  it("los pedidos sin líneas los repara line-repair, no este camino", () => {
    assert.equal(run({ storedByOrder: new Map() }).length, 0);
  });
});

describe("ordersNeedingLines con ventas de ítems todos anulados", () => {
  it("no ocupan cupo de reparación", () => {
    const existing = [{ id: "a", fudo_order_id: 1 }, { id: "b", fudo_order_id: 2 }];
    const r = ordersNeedingLines(existing, new Set(), new Set([1, 2]), 15, 0, new Set([1]));
    assert.deepEqual(r.map((o) => o.id), ["b"]);
  });
});

describe("uniqueSalesById", () => {
  it("deja una sola venta por id", () => {
    assert.deepEqual(uniqueSalesById([{ id: 1 }, { id: 2 }, { id: 1 }]).map((s) => s.id), [1, 2]);
  });
});

describe("planSalesImport y descuentos", () => {
  const sale = () => parseFudoSales({ data: [{ id: "5", attributes: { saleType: "TAKEAWAY", saleState: "CLOSED", total: 16960, createdAt: "2026-12-01T10:00:00Z" }, relationships: { items: { data: [] } } }] });
  const base = { sales: sale(), itemsBySale: new Map(), productsByFudoId: new Map(), clientsByFudoId: new Map(), clientsByPhone: new Map() };
  const existing = (over: Record<string, unknown> = {}) => [{ id: "o", fudo_order_id: 5, channel: "fudo", status: "Finalizados", fudo_sale_state: "CLOSED", total: 16960, ...over }];

  it("sin dato del descuento (Fudo rechazó el include) no escribe ni un 0", () => {
    const plan = planSalesImport({ ...base, existing: existing({ discount: 4240, discount_label: "20 %" }) });
    assert.deepEqual(plan.updates, []);
  });

  it("compara el descuento en centavos enteros", () => {
    const known = new Map([[5, { discount: 4240, label: "20 %" }]]);
    assert.deepEqual(planSalesImport({ ...base, existing: existing({ discount: 4240.004, discount_label: "20 %" }), discountBySale: known }).updates, []);
    assert.equal(planSalesImport({ ...base, existing: existing({ discount: 4240.01, discount_label: "20 %" }), discountBySale: known }).updates.length, 1);
  });

  it("con dato distinto actualiza; con el mismo no escribe; comparar contra 0 por defecto", () => {
    const known = new Map([[5, { discount: 4240, label: "20 %" }]]);
    assert.equal(planSalesImport({ ...base, existing: existing(), discountBySale: known }).updates[0]?.discount, 4240);
    assert.deepEqual(planSalesImport({ ...base, existing: existing({ discount: 4240, discount_label: "20 %" }), discountBySale: known }).updates, []);
    assert.deepEqual(planSalesImport({ ...base, existing: existing(), discountBySale: new Map([[5, { discount: 0, label: null }]]) }).updates, []);
  });

  it("una venta anulada conserva el último descuento", () => {
    const canceled = parseFudoSales({ data: [{ id: "5", attributes: { saleType: "TAKEAWAY", saleState: "CANCELED", total: 0 }, relationships: { items: { data: [] } } }] });
    const plan = planSalesImport({ ...base, sales: canceled, existing: existing({ status: "Finalizados" }), discountBySale: new Map([[5, { discount: 0, label: null }]]) });
    assert.equal(plan.updates[0]?.discount, undefined);
  });

  it("el alta guarda el descuento", () => {
    const plan = planSalesImport({ ...base, existing: [], discountBySale: new Map([[5, { discount: 4240, label: "20 %" }]]) });
    assert.deepEqual([plan.inserts[0]?.discount, plan.inserts[0]?.discount_label], [4240, "20 %"]);
  });
});

describe("syncSales: líneas y descuentos contra D1 de prueba", () => {
  interface ItemSpec { id: number; product: number; qty?: number; price: number; canceled?: boolean }
  interface DiscSpec { id: number; amount?: number; percentage?: number | null; maxAmount?: number | null; canceled?: boolean; item?: number; template?: string }
  interface SaleSpec {
    id: number; state?: string; createdAt: string; total: number; items: ItemSpec[]; discounts?: DiscSpec[];
    /** Ítems que la venta lista pero que `included` no trae (respuesta incompleta). */
    missingItems?: number[];
  }
  interface Scenario { sales: SaleSpec[]; rejectDiscounts?: boolean; repeatFirst?: boolean; emptyCatalog?: boolean }

  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString().slice(0, 19) + "Z";
  const ref = (type: string, id: number) => ({ data: { id: String(id), type } });

  function saleJson(s: SaleSpec) {
    return {
      type: "Sale", id: String(s.id),
      attributes: { createdAt: s.createdAt, total: s.total, saleType: "TAKEAWAY", saleState: s.state ?? "CLOSED", comment: null },
      relationships: {
        customer: { data: null }, payments: { data: [] },
        items: { data: s.items.map((i) => ({ id: String(i.id), type: "Item" })) },
        discounts: { data: (s.discounts ?? []).map((d) => ({ id: String(d.id), type: "Discount" })) },
      },
    };
  }
  function includedJson(sales: readonly SaleSpec[]) {
    return sales.flatMap((s) => [
      ...s.items.filter((i) => !s.missingItems?.includes(i.id)).map((i) => ({
        type: "Item", id: String(i.id), attributes: { quantity: i.qty ?? 1, price: i.price, canceled: i.canceled === true, comment: null },
        relationships: { product: ref("Product", i.product) },
      })),
      ...(s.discounts ?? []).flatMap((d) => [
        {
          type: "Discount", id: String(d.id),
          attributes: { amount: d.amount ?? 0, percentage: d.percentage ?? null, maxAmount: d.maxAmount ?? null, canceled: d.canceled === true },
          relationships: { sale: ref("Sale", s.id), ...(d.item ? { item: ref("Item", d.item) } : {}), ...(d.template ? { discountTemplate: ref("DiscountTemplate", d.id) } : {}) },
        },
        ...(d.template ? [{ type: "DiscountTemplate", id: String(d.id), attributes: { name: d.template } }] : []),
      ]),
    ]);
  }

  function fakeFudo(scenario: Scenario) {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (url.includes("/sales?")) {
        if (scenario.rejectDiscounts && url.includes("discounts")) return new Response("{}", { status: 400 });
        const from = /gte\.([0-9T:-]+)/.exec(url)?.[1] ?? "";
        const type = /saleType\]=eq\.(\S+?)&/.exec(url)?.[1];
        const listed = type === "TAKEAWAY" ? scenario.sales.filter((s) => s.createdAt.slice(0, 19) >= from) : [];
        const rows = scenario.repeatFirst && listed.length ? [...listed, listed[0]!] : listed;
        return json({ data: rows.map(saleJson), included: includedJson(rows) });
      }
      if (url.includes("/products?") && !scenario.emptyCatalog) {
        return json({ data: [10, 11, 12, 13, 99].map((id) => ({ id: String(id), attributes: { name: `Producto ${id}`, price: 1, active: true } })) });
      }
      return json({ data: [] });
    }) as typeof fetch;
    return { restore: () => { globalThis.fetch = original; } };
  }

  const kv = { get: async () => "token", put: async () => undefined } as never;
  const envOf = (db: ReturnType<typeof createTestDb>) =>
    ({
      DB: db, FUDO_KV: kv, FUDO_API_URL: "http://x", FUDO_AUTH_URL: "http://x/auth", FUDO_PUBLIC_API_URL: "http://fudo.test",
      FUDO_API_KEY: "k", FUDO_API_SECRET: "s", FUDO_CLIENT_ID: "c", FUDO_CLIENT_SECRET: "s",
    }) as Parameters<typeof syncSales>[0];

  const run = (db: ReturnType<typeof createTestDb>) => syncSales(envOf(db), false, null, { quick: true });
  const withFudo = async (scenario: Scenario, body: () => Promise<void>) => {
    const fudo = fakeFudo(scenario);
    try {
      await body();
    } finally {
      fudo.restore();
    }
  };
  const lines = (db: ReturnType<typeof createTestDb>, fudoId: number) =>
    db.raw.prepare("SELECT i.id, i.fudo_product_id AS p, i.qty, i.unit_price_cents AS c FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.fudo_order_id = ? ORDER BY i.fudo_product_id, i.unit_price_cents").all(fudoId).map((r) => ({ ...(r as object) })) as Array<{ id: string; p: number; qty: number; c: number }>;
  const shape = (rows: ReturnType<typeof lines>) => rows.map(({ p, qty, c }) => [p, qty, c]);
  const orderRow = (db: ReturnType<typeof createTestDb>, fudoId: number) =>
    ({ ...(db.raw.prepare("SELECT items_desc, total_cents, discount_cents, discount_label, status FROM orders WHERE fudo_order_id = ?").get(fudoId) as Record<string, unknown>) });
  const liveVersion = (db: ReturnType<typeof createTestDb>) => (db.raw.prepare("SELECT COALESCE(SUM(version),0) AS v FROM live_versions").get() as { v: number }).v;

  const BASE: SaleSpec = {
    id: 700, createdAt: hoursAgo(1), total: 16960,
    items: [{ id: 1, product: 10, price: 9600 }, { id: 2, product: 11, price: 8000 }, { id: 3, product: 12, price: 3600 }],
    discounts: [{ id: 50, percentage: 20 }],
  };

  it("el alta guarda líneas y descuento; la segunda corrida no escribe nada", async () => {
    const db = createTestDb();
    await withFudo({ sales: [BASE] }, async () => {
      await run(db);
      assert.equal(lines(db, 700).length, 3);
      assert.deepEqual(orderRow(db, 700), { items_desc: orderRow(db, 700).items_desc, total_cents: 1696000, discount_cents: 424000, discount_label: "20 %", status: "Finalizados" });
      const ids = lines(db, 700).map((l) => l.id);
      const version = liveVersion(db);
      await run(db);
      await run(db);
      assert.deepEqual(lines(db, 700).map((l) => l.id), ids, "las líneas no se reescribieron");
      assert.equal(liveVersion(db), version);
    });
  });

  it("la misma venta repetida en el listado no duplica las líneas", async () => {
    const db = createTestDb();
    await withFudo({ sales: [BASE], repeatFirst: true }, async () => {
      const r = await run(db);
      assert.equal(r.salesSeen, 1);
      assert.equal(lines(db, 700).length, 3);
      assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n, 1);
    });
  });

  it("ítem agregado: se reemplazan las líneas y el texto; después converge", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.sales = [{ ...BASE, total: 18960, items: [...BASE.items, { id: 4, product: 13, qty: 2, price: 2001 }] }];
      const r = await run(db);
      assert.equal(r.linesRefreshed, 1);
      assert.deepEqual(shape(lines(db, 700)), [[10, 1, 960000], [11, 1, 800000], [12, 1, 360000], [13, 2, 100050]]);
      assert.match(String(orderRow(db, 700).items_desc), /2x/);
      const ids = lines(db, 700).map((l) => l.id);
      const again = await run(db);
      assert.equal(again.linesRefreshed, 0);
      assert.deepEqual(lines(db, 700).map((l) => l.id), ids);
    });
  });

  it("ítem anulado: la línea desaparece", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.sales = [{ ...BASE, items: [BASE.items[0]!, { ...BASE.items[1]!, canceled: true }, BASE.items[2]!] }];
      await run(db);
      assert.deepEqual(shape(lines(db, 700)), [[10, 1, 960000], [12, 1, 360000]]);
    });
  });

  it("producto cambiado por otro del mismo precio", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.sales = [{ ...BASE, items: [BASE.items[0]!, { ...BASE.items[1]!, product: 99 }, BASE.items[2]!] }];
      await run(db);
      assert.deepEqual(lines(db, 700).map((l) => l.p), [10, 12, 99]);
    });
  });

  it("todos los ítems anulados: quedan cero líneas y el texto vuelve al de relleno", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.sales = [{ ...BASE, items: BASE.items.map((i) => ({ ...i, canceled: true })) }];
      await run(db);
      assert.equal(lines(db, 700).length, 0);
      assert.equal(orderRow(db, 700).items_desc, "Venta Fudo #700");
      const version = liveVersion(db);
      await run(db);
      assert.equal(lines(db, 700).length, 0);
      assert.equal(liveVersion(db), version);
    });
  });

  it("una respuesta incompleta (falta un ítem) nunca borra", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      const before = lines(db, 700).map((l) => l.id);
      scenario.sales = [{ ...BASE, missingItems: [2] }];
      const r = await run(db);
      assert.equal(r.linesRefreshed, 0);
      assert.deepEqual(lines(db, 700).map((l) => l.id), before);
    });
  });

  it("con el catálogo de Fudo vacío no refresca ni acredita puntos; la próxima corrida con catálogo sí", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      db.raw.exec(`
        INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u1', 'u1@x.test', 'cliente', '2026-01-01', '2026-01-01');
        INSERT INTO clients (id, name, user_id, phone_verified_at) VALUES ('c1', 'Ana', 'u1', '2026-01-01T00:00:00Z');
        UPDATE orders SET client_id = 'c1' WHERE fudo_order_id = 700;`);
      const before = lines(db, 700).map((l) => l.id);
      scenario.sales = [{ ...BASE, items: [...BASE.items, { id: 4, product: 13, price: 500 }] }];
      scenario.emptyCatalog = true;
      const empty = await run(db);
      assert.equal(empty.linesRefreshed, 0);
      assert.deepEqual(lines(db, 700).map((l) => l.id), before);
      const points = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM points_ledger WHERE client_id = 'c1'").get() as { n: number }).n;
      assert.equal(points(), 0, "con líneas viejas no se acreditan puntos");
      scenario.emptyCatalog = false;
      const ok = await run(db);
      assert.equal(ok.linesRefreshed, 1);
      assert.equal(lines(db, 700).length, 4);
      assert.equal(points(), 1, "al converger se acreditan");
    });
  });

  it("una venta anulada no toca las líneas ni el descuento", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      const before = lines(db, 700).map((l) => l.id);
      scenario.sales = [{ ...BASE, state: "CANCELED", total: 0, items: [], discounts: [] }];
      await run(db);
      assert.deepEqual(lines(db, 700).map((l) => l.id), before);
      assert.deepEqual([orderRow(db, 700).status, orderRow(db, 700).discount_cents], ["Cancelado", 424000]);
    });
  });

  it("dos corridas a la vez terminan con un solo juego de líneas", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.sales = [{ ...BASE, items: [...BASE.items, { id: 4, product: 13, price: 500 }] }];
      await Promise.all([run(db), run(db)]);
      assert.equal(lines(db, 700).length, 4);
    });
  });

  it("un descuento que aparece o se anula después se actualiza", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [{ ...BASE, discounts: [] }] };
    await withFudo(scenario, async () => {
      await run(db);
      assert.deepEqual([orderRow(db, 700).discount_cents, orderRow(db, 700).discount_label], [0, null]);
      scenario.sales = [{ ...BASE, discounts: [{ id: 50, percentage: 20, template: "Promo" }] }];
      await run(db);
      assert.deepEqual([orderRow(db, 700).discount_cents, orderRow(db, 700).discount_label], [424000, "Promo 20 %"]);
      scenario.sales = [{ ...BASE, discounts: [{ id: 50, percentage: 20, template: "Promo", canceled: true }] }];
      await run(db);
      assert.deepEqual([orderRow(db, 700).discount_cents, orderRow(db, 700).discount_label], [0, null]);
    });
  });

  it("si Fudo rechaza discounts con 400, la sync sigue y no pisa con 0 el descuento guardado", async () => {
    const db = createTestDb();
    const scenario: Scenario = { sales: [BASE] };
    await withFudo(scenario, async () => {
      await run(db);
      scenario.rejectDiscounts = true;
      scenario.sales = [BASE, { ...BASE, id: 701, total: 1000, items: [{ id: 9, product: 10, price: 1000 }], discounts: [] }];
      const r = await run(db);
      assert.equal(r.ordersCreated, 1);
      assert.equal(orderRow(db, 700).discount_cents, 424000);
      assert.equal(orderRow(db, 701).discount_cents, 0);
    });
  });
});
