import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { channelKey, compareChannels, isReportable, reportableOnly } from "../src/lib/reports/channels.ts";
import { byChannel, type ExecutiveOrder } from "../src/lib/reports/executive.ts";
import { salesSummary, type ReportOrder } from "../src/lib/reports/analytics.ts";

const fudo = (source: string | null, type: string | null) => ({ channel: "fudo", fudo_source: source, fudo_sale_type: type });

describe("reportableOnly", () => {
  it("excluye el salón (EAT-IN) y conserva los pedidos sin tipo de venta", () => {
    const list = [fudo("local", "EAT-IN"), fudo("local", "DELIVERY"), fudo("local", null), { channel: "web", fudo_sale_type: null }, { channel: "web" }];
    assert.equal(isReportable(list[0]!), false);
    assert.deepEqual(reportableOnly(list), list.slice(1));
  });
});

describe("channelKey", () => {
  it("deja los canales propios tal cual", () => {
    assert.deepEqual(["web", "whatsapp", "mostrador"].map((channel) => channelKey({ channel })), ["web", "whatsapp", "mostrador"]);
  });
  it("abre el local de Fudo en delivery y take away", () => {
    assert.equal(channelKey(fudo("local", "DELIVERY")), "local_delivery");
    assert.equal(channelKey(fudo("local", "TAKEAWAY")), "local_takeaway");
  });
  it("las apps van en su fila aunque sean delivery o take away", () => {
    for (const app of ["pedidosya", "rappi", "morfy"]) {
      assert.equal(channelKey(fudo(app, "DELIVERY")), app);
      assert.equal(channelKey(fudo(app, "TAKEAWAY")), app);
    }
  });
  it("un pedido de Fudo sin origen ni tipo conserva su clave de respaldo", () => {
    assert.equal(channelKey(fudo(null, null)), "fudo");
    assert.equal(channelKey(fudo("local", null)), "local");
  });
});

describe("orden de canales", () => {
  it("sigue el orden fijo y manda los desconocidos al final", () => {
    const keys = ["morfy", "zeta", "web", "rappi", "local_takeaway", "fudo", "pedidosya", "local_delivery", "mostrador", "whatsapp"];
    assert.deepEqual(keys.sort(compareChannels), [
      "web", "whatsapp", "mostrador", "local_delivery", "local_takeaway", "pedidosya", "rappi", "morfy", "fudo", "zeta",
    ]);
  });
});

const RANGE = { from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z" };
const base = { client_id: null, status: "Finalizados", total: 1000, delivery_fee: 0, payment_method: null, items_desc: "", created_at: "2026-10-05T15:00:00Z", accepted_at: null, ready_at: null, picked_up_at: null, delivered_at: null };

describe("informes por canal", () => {
  const orders: ReportOrder[] = [
    { ...base, id: "1", channel: "fudo", fudo_source: "morfy", fudo_sale_type: "DELIVERY" },
    { ...base, id: "2", channel: "fudo", fudo_source: "local", fudo_sale_type: "TAKEAWAY" },
    { ...base, id: "3", channel: "web" },
    { ...base, id: "4", channel: "fudo", fudo_source: "pedidosya", fudo_sale_type: "TAKEAWAY" },
    { ...base, id: "5", channel: "fudo", fudo_source: "local", fudo_sale_type: "DELIVERY" },
  ];
  it("Informes agrupa por canal en el orden fijo", () => {
    assert.deepEqual(salesSummary(orders, RANGE, "channel").groups.map((g) => g.key), ["web", "local_delivery", "local_takeaway", "pedidosya", "morfy"]);
  });
  it("el ejecutivo usa las mismas claves y el mismo orden", () => {
    assert.deepEqual(byChannel(orders as ExecutiveOrder[], RANGE).map((r) => r.channel), ["web", "local_delivery", "local_takeaway", "pedidosya", "morfy"]);
  });
});
