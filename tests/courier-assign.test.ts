import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCandidates,
  courierMayActOn,
  courierMaySelfAssign,
  courierOwnership,
  ordersVisibleToCourier,
  courierPicker,
  needsAutoAssign,
  parseAssignMode,
  pickCourier,
} from "../src/lib/courier-assign.ts";

const NORA = { userId: "u-nora", name: "Nora" };
const BETO = { userId: "u-beto", name: "Beto" };
const ANA = { userId: "u-ana", name: "Ana" };

const { planSalesImport, parseFudoSales } = await import("../workers/fudo-gateway/src/sales.ts");

describe("modo de asignación: valor guardado", () => {
  it("sin valor o con uno desconocido es libre", () => {
    assert.equal(parseAssignMode(undefined), "libre");
    assert.equal(parseAssignMode(null), "libre");
    assert.equal(parseAssignMode("cualquiera"), "libre");
  });
  it("respeta manual y automático", () => {
    assert.equal(parseAssignMode("manual"), "manual");
    assert.equal(parseAssignMode("automatico"), "automatico");
  });
});

const libre = { courier_user_id: null, courier_name: null };
const deNora = { courier_user_id: "u-nora", courier_name: "Nora" };
const deBeto = { courier_user_id: "u-beto", courier_name: "Beto" };
const huerfano = { courier_user_id: null, courier_name: "Beto" };

describe("de quién es un pedido", () => {
  it("suyo, libre, ajeno o huérfano según el usuario, nunca según el nombre", () => {
    assert.equal(courierOwnership(deNora, "u-nora"), "mine");
    assert.equal(courierOwnership(libre, "u-nora"), "free");
    assert.equal(courierOwnership(deBeto, "u-nora"), "other");
    assert.equal(courierOwnership(huerfano, "u-nora"), "orphan");
  });
  it("un homónimo con otro usuario no es dueño del pedido", () => {
    assert.equal(courierOwnership({ courier_user_id: "u-otra-nora", courier_name: "Nora" }, "u-nora"), "other");
    assert.equal(courierOwnership({ courier_user_id: null, courier_name: "Nora" }, "u-nora"), "orphan");
  });
});

describe("compuerta del repartidor (403 fuera de libre)", () => {
  it("en libre puede tomar un pedido sin asignar", () => {
    assert.equal(courierMaySelfAssign("libre"), true);
    assert.equal(courierMayActOn("libre", libre, "u-nora"), true);
  });
  it("en manual y automático no puede autoasignarse", () => {
    assert.equal(courierMayActOn("manual", libre, "u-nora"), false);
    assert.equal(courierMayActOn("automatico", libre, "u-nora"), false);
    assert.equal(courierMayActOn("manual", deBeto, "u-nora"), false);
  });
  it("lo suyo lo sigue entregando en cualquier modo", () => {
    assert.equal(courierMayActOn("manual", deNora, "u-nora"), true);
    assert.equal(courierMayActOn("automatico", deNora, "u-nora"), true);
  });
  it("un homónimo no hereda los pedidos: fuera de libre no puede tocarlos", () => {
    assert.equal(courierMayActOn("manual", { courier_user_id: "u-otra-nora", courier_name: "Nora" }, "u-nora"), false);
  });
});

describe("pedidos que ve cada repartidor", () => {
  const orders = [{ id: "a", ...deNora }, { id: "b", ...libre }, { id: "c", ...deBeto }, { id: "d", courier_user_id: "u-otra-nora", courier_name: "Nora" }];
  it("sin pozo ve solo lo suyo por usuario, aunque otro se llame igual", () => {
    assert.deepEqual(ordersVisibleToCourier(orders, "u-nora", false).map((o) => o.id), ["a"]);
  });
  it("cambiarse el nombre no le hace perder sus pedidos", () => {
    const renamed = [{ id: "a", courier_user_id: "u-nora", courier_name: "Nora Gómez" }];
    assert.deepEqual(ordersVisibleToCourier(renamed, "u-nora", false).map((o) => o.id), ["a"]);
  });
  it("con pozo ve todo", () => {
    assert.equal(ordersVisibleToCourier(orders, "u-nora", true).length, 4);
  });
});

describe("elección en modo automático", () => {
  it("gana el de menos pedidos en curso", () => {
    const c = buildCandidates([NORA, BETO], ["u-nora", "u-nora", "u-beto"], new Map());
    assert.deepEqual(pickCourier(c), BETO);
  });
  it("empate: el que hace más que no recibe uno (nunca primero)", () => {
    const last = new Map([["Nora", "2026-11-12T20:00:00Z"], ["Beto", "2026-11-12T19:00:00Z"]]);
    assert.deepEqual(pickCourier(buildCandidates([NORA, BETO], [], last)), BETO);
    assert.deepEqual(pickCourier(buildCandidates([NORA, BETO, ANA], [], last)), ANA);
  });
  it("sin habilitados no asigna", () => {
    assert.equal(pickCourier(buildCandidates([], ["u-nora"], new Map())), null);
  });
  it("varios pedidos en una corrida se reparten", () => {
    const next = courierPicker(buildCandidates([NORA, BETO], [], new Map()), "2026-11-12T21:00:00Z");
    assert.deepEqual([next()?.userId, next()?.userId].sort(), ["u-beto", "u-nora"]);
  });
  it("dos habilitados con el mismo nombre son dos candidatos distintos y la carga se cuenta por usuario", () => {
    const gemelas = [{ userId: "u-1", name: "Nora" }, { userId: "u-2", name: "Nora" }];
    const c = buildCandidates(gemelas, ["u-1", "u-1"], new Map());
    assert.deepEqual(pickCourier(c), gemelas[1]);
  });
  it("solo aplica a deliveries sin repartidor, y solo en automático", () => {
    const web = { courier_user_id: null, courier_name: null, channel: "web", delivery_address: "Calle 1" };
    assert.equal(needsAutoAssign("automatico", web), true);
    assert.equal(needsAutoAssign("libre", web), false);
    assert.equal(needsAutoAssign("manual", web), false);
    assert.equal(needsAutoAssign("automatico", { ...web, courier_name: "Beto", courier_user_id: "u-beto" }), false);
    assert.equal(needsAutoAssign("automatico", { ...web, courier_name: "Beto" }), false);
    assert.equal(needsAutoAssign("automatico", { ...web, delivery_address: null }), false);
    assert.equal(needsAutoAssign("automatico", { courier_user_id: null, courier_name: null, channel: "fudo", fudo_sale_type: "TAKEAWAY" }), false);
    assert.equal(needsAutoAssign("automatico", { courier_user_id: null, courier_name: null, channel: "fudo", fudo_sale_type: "DELIVERY" }), true);
  });
});

describe("Fudo en modo automático", () => {
  const sales = (saleType: string, saleState: string) =>
    parseFudoSales({ data: [{ type: "Sale", id: "700", attributes: { createdAt: "2026-11-10T00:00:00Z", closedAt: null, total: 100, saleType, saleState }, relationships: { items: { data: [] }, payments: { data: [] } } }] });
  const plan = (saleType: string, over: Record<string, unknown> = {}) =>
    planSalesImport({
      sales: sales(saleType, "DELIVERY-SENT"), itemsBySale: new Map(), productsByFudoId: new Map(), clientsByFudoId: new Map(), clientsByPhone: new Map(),
      now: "2026-11-10T00:30:00Z", soleCourier: null, assignCourier: () => ANA,
      existing: [{ id: "o1", fudo_order_id: 700, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", client_id: "c", fudo_source: "local", courier_name: null, courier_user_id: null, ...over }],
    });

  it("asigna con el selector automático al pasar a «Enviado»", () => {
    assert.deepEqual(plan("DELIVERY").autoAssign, [{ id: "o1", courier_name: "Ana", courier_user_id: "u-ana" }]);
  });
  it("nunca pisa un repartidor asignado", () => {
    assert.deepEqual(plan("DELIVERY", { courier_name: "Beto", courier_user_id: "u-beto" }).autoAssign, []);
  });
  it("no aplica a take away", () => {
    assert.deepEqual(plan("TAKEAWAY").autoAssign, []);
  });
});
