import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildOrderSummaryEmail, formatMoney, paymentLabel } from "../src/lib/email/order-summary.ts";
import { sendDeliverySummary, type DeliveryEmailDeps } from "../src/lib/email/delivery-email.ts";

const base = {
  customerName: "Ana",
  items: [
    { name: "Muzzarella", qty: 2, unitPrice: 9000 },
    { name: "Fugazzeta <b>", qty: 1, unitPrice: 10500 },
  ],
  deliveryFee: 1500,
  total: 30000,
  paymentMethod: "Mercado Pago",
};

describe("resumen de pedido", () => {
  it("formatea pesos con punto de miles", () => {
    assert.equal(formatMoney(30000), "$ 30.000");
    assert.equal(formatMoney(999), "$ 999");
  });

  it("incluye ítems, envío, total y forma de pago", () => {
    const { html, text, subject } = buildOrderSummaryEmail(base);
    assert.ok(subject.includes("La Gambeta"));
    assert.ok(text.includes("2 x Muzzarella  $ 18.000"));
    assert.ok(text.includes("Envío: $ 1.500"));
    assert.ok(text.includes("Total: $ 30.000"));
    assert.ok(text.includes("Forma de pago: Mercado Pago"));
    assert.ok(html.includes("$ 30.000"));
  });

  it("escapa nombres de producto y dirección", () => {
    const { html } = buildOrderSummaryEmail({ ...base, deliveryAddress: "<i>Calle</i>" });
    assert.ok(html.includes("Fugazzeta &lt;b&gt;"));
    assert.ok(html.includes("&lt;i&gt;Calle&lt;/i&gt;"));
    assert.ok(!html.includes("<b>"));
  });

  it("muestra el descuento cuando ítems + envío superan el total", () => {
    const { text } = buildOrderSummaryEmail({ ...base, total: 28000 });
    assert.ok(text.includes("Descuentos y saldo a favor: -$ 2.000"));
  });

  it("retiro: sin línea de envío", () => {
    const { text } = buildOrderSummaryEmail({ ...base, pickup: true, deliveryFee: 0, total: 28500 });
    assert.ok(!text.includes("Envío:"));
    assert.ok(text.includes("Retiro en el local"));
  });

  it("forma de pago: saldo a favor y sin dato", () => {
    assert.equal(paymentLabel(null, 0, 5000), "Saldo a favor");
    assert.equal(paymentLabel(null, 1000), "No informada");
    assert.equal(paymentLabel(null, 0, 0, true), "Canje de puntos");
    assert.equal(paymentLabel(null, 0, 5000, true), "Canje de puntos y saldo a favor");
    assert.equal(paymentLabel(null, 0), "No informada");
    assert.equal(paymentLabel("Efectivo", 1000), "Efectivo");
  });
});

function fakeDeps(email: string | null) {
  const sent: string[] = [];
  let claimed = false;
  const released: string[] = [];
  const deps: DeliveryEmailDeps = {
    load: async () => ({ email, summary: base }),
    claim: async () => (claimed ? false : (claimed = true)),
    release: async (id) => {
      released.push(id);
      claimed = false;
    },
    brand: async () => ({ name: "La Gambeta" }),
    send: async (m) => {
      sent.push(m.to);
    },
  };
  return { deps, sent, released };
}

describe("envío al entregar", () => {
  it("manda una sola vez aunque se dispare dos veces", async () => {
    const { deps, sent } = fakeDeps("ana@x.test");
    assert.equal(await sendDeliverySummary(deps, "o1"), "sent");
    assert.equal(await sendDeliverySummary(deps, "o1"), "duplicate");
    assert.deepEqual(sent, ["ana@x.test"]);
  });

  it("sin email no manda ni consume la marca", async () => {
    const { deps, sent } = fakeDeps(null);
    assert.equal(await sendDeliverySummary(deps, "o1"), "no-email");
    assert.equal(sent.length, 0);
  });

  it("un fallo del correo no lanza", async () => {
    const { deps } = fakeDeps("ana@x.test");
    deps.send = async () => {
      throw new Error("caído");
    };
    assert.equal(await sendDeliverySummary(deps, "o1"), "error");
  });

  it("si el envío falla libera la marca y un reintento lo manda", async () => {
    const { deps, sent, released } = fakeDeps("ana@x.test");
    const send = deps.send;
    deps.send = async () => {
      throw new Error("caído");
    };
    assert.equal(await sendDeliverySummary(deps, "o1"), "error");
    assert.deepEqual(released, ["o1"]);
    deps.send = send;
    assert.equal(await sendDeliverySummary(deps, "o1"), "sent");
    assert.deepEqual(sent, ["ana@x.test"]);
  });
});
