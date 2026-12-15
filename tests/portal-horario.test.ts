import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDemoDb, setConfig } from "./helpers/demo-db.ts";
import { closedForNow, closedHoursMessage } from "../src/lib/scheduling.ts";

const { closedHoursRejection, portalClosedByHours } = await import("../src/lib/client-order-gate.ts");
const { createDeliveryOrder } = await import("../src/lib/orders-create.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const HOURS = { open: "10:00", close: "23:00", days: ALL_DAYS };
// Hora de Argentina = UTC-3. Martes 20/10/2026.
const ar = (hhmm: string, day = "2026-10-20") => new Date(`${day}T${hhmm}:00-03:00`);

describe("closedForNow", () => {
  it("abierto dentro del horario y cerrado fuera", () => {
    assert.equal(closedForNow(ar("12:00"), HOURS), false);
    assert.equal(closedForNow(ar("09:00"), HOURS), true);
    assert.equal(closedForNow(ar("23:30"), HOURS), true);
  });

  it("justo a la hora de apertura abre y justo a la de cierre ya está cerrado", () => {
    assert.equal(closedForNow(ar("10:00"), HOURS), false);
    assert.equal(closedForNow(ar("09:59"), HOURS), true);
    assert.equal(closedForNow(ar("22:59"), HOURS), false);
    assert.equal(closedForNow(ar("23:00"), HOURS), true);
  });

  it("usa la hora de Argentina, no la del servidor", () => {
    // 02:00 UTC del miércoles son las 23:00 del martes en Argentina: ya cerró.
    assert.equal(closedForNow(new Date("2026-10-21T02:00:00Z"), HOURS), true);
    assert.equal(closedForNow(new Date("2026-10-21T01:59:00Z"), HOURS), false);
  });

  it("un horario que cruza la medianoche sigue abierto después de las 00:00", () => {
    const night = { open: "20:00", close: "02:00", days: ALL_DAYS };
    assert.equal(closedForNow(ar("21:00"), night), false);
    assert.equal(closedForNow(ar("01:30", "2026-10-21"), night), false);
    assert.equal(closedForNow(ar("02:00", "2026-10-21"), night), true);
    assert.equal(closedForNow(ar("12:00"), night), true);
  });

  it("un día no laborable está cerrado y la madrugada cuenta para el día en que abrió", () => {
    const sinMartes = { open: "10:00", close: "23:00", days: [0, 1, 3, 4, 5, 6] };
    assert.equal(closedForNow(ar("12:00"), sinMartes), true);
    assert.equal(closedForNow(ar("12:00", "2026-10-21"), sinMartes), false);
    const nightSinMartes = { open: "20:00", close: "02:00", days: [0, 1, 3, 4, 5, 6] };
    assert.equal(closedForNow(ar("21:00"), nightSinMartes), true);
    assert.equal(closedForNow(ar("01:00", "2026-10-21"), nightSinMartes), true);
  });

  it("un horario mal cargado no cierra", () => {
    assert.equal(closedForNow(ar("03:00"), { open: "abc", close: "23:00", days: ALL_DAYS }), false);
    assert.equal(closedForNow(ar("03:00"), { open: "10:00", close: "", days: ALL_DAYS }), false);
    assert.equal(closedForNow(ar("03:00"), { open: "10:00", close: "10:00", days: ALL_DAYS }), false);
  });
});

describe("closedHoursMessage", () => {
  it("dice cuándo atiende y que se puede programar", () => {
    const message = closedHoursMessage(HOURS);
    assert.match(message, /^Ahora estamos cerrados\. Atendemos .*10:00 a 23:00/);
    assert.match(message, /Dejá tu pedido programado y lo preparamos para esa hora\.$/);
  });
});

describe("closedHoursRejection (pedido inmediato del portal)", () => {
  const withHours = (open: string, close: string, extra?: (s: Parameters<typeof setConfig>[0]) => void) =>
    createDemoDb((s) => {
      setConfig(s, "horario_apertura", open);
      setConfig(s, "horario_cierre", close);
      extra?.(s);
    });

  it("cerrado: rechaza con closed_hours y el mensaje del horario", async () => {
    const demo = withHours("10:00", "11:00");
    const out = await closedHoursRejection(demo.db, ar("12:00"));
    assert.equal(out?.code, "closed_hours");
    assert.match(out?.error ?? "", /Atendemos .*10:00 a 11:00/);
    assert.match(out?.error ?? "", /programado/);
  });

  it("abierto: no rechaza", async () => {
    assert.equal(await closedHoursRejection(withHours("10:00", "23:00").db, ar("12:00")), null);
  });

  it("la pausa manual tiene prioridad: no responde closed_hours", async () => {
    const demo = withHours("10:00", "11:00", (s) => setConfig(s, "modo_pausa", true));
    assert.equal(await closedHoursRejection(demo.db, ar("12:00")), null);
    const inactive = withHours("10:00", "11:00", (s) => setConfig(s, "tienda_activa", false));
    assert.equal(await closedHoursRejection(inactive.db, ar("12:00")), null);
  });

  it("horario mal cargado no bloquea", async () => {
    assert.equal(await closedHoursRejection(withHours("nada", "23:00").db, ar("03:00")), null);
  });

  it("portalClosedByHours respeta la pausa y el horario", () => {
    assert.equal(portalClosedByHours({ paused: false, hours: HOURS }, ar("08:00")), true);
    assert.equal(portalClosedByHours({ paused: true, hours: HOURS }, ar("08:00")), false);
    assert.equal(portalClosedByHours({ paused: false, hours: HOURS }, ar("12:00")), false);
  });
});

describe("rutas del portal", () => {
  const route = read("src/app/api/client/orders/route.ts");
  const post = route.slice(route.indexOf("export async function POST"));

  it("el pedido inmediato cerrado responde 409 antes de abrir el pago o crear el pedido", () => {
    const gate = post.indexOf("closedHoursRejection(");
    assert.ok(gate > 0);
    assert.match(post.slice(gate - 80, gate + 200), /!scheduledInput[\s\S]*status: 409/);
    assert.ok(gate < post.indexOf("startOnlinePayment("), "cubre el pago online de Mercado Pago");
    assert.ok(gate < post.indexOf("createDeliveryOrder("));
  });

  it("el programado no pasa por la regla: solo la valida checkClientSchedule", () => {
    const gate = post.indexOf("closedHoursRejection(");
    assert.match(post.slice(gate - 80, gate), /if \(!scheduledInput\)/);
    assert.ok(post.indexOf("checkClientSchedule(") > gate);
  });

  it("la pausa sigue respondiendo closed desde priceOrder y el horario no está en el cobro ni en el alta", () => {
    assert.match(read("src/lib/orders-create.ts"), /"El local no está tomando pedidos en este momento\.", "closed"/);
    for (const file of ["src/lib/orders-create.ts", "src/lib/payments/intents.ts", "src/lib/agent/order-actions.ts", "src/app/api/orders/route.ts"]) {
      assert.doesNotMatch(read(file), /closedHoursRejection|closed_hours|closedForNow/, file);
    }
  });

  it("el único otro lugar donde se crea un pedido del portal es la propia ruta", () => {
    const callers = ["src/app/api/client/payments/[id]/route.ts", "src/app/api/client/quote/route.ts"];
    for (const file of callers) assert.doesNotMatch(read(file), /startOnlinePayment|createDeliveryOrder/, file);
  });
});

describe("un pedido ya decidido se crea aunque el local esté cerrado", () => {
  it("createDeliveryOrder no mira el horario (un pago acreditado después del cierre crea el pedido)", async () => {
    const demo = createDemoDb((s) => {
      setConfig(s, "horario_apertura", "00:00");
      setConfig(s, "horario_cierre", "00:01");
    });
    const before = demo.store.orders.length;
    const result = await createDeliveryOrder(demo.db, {
      clientId: String(demo.store.clients[0]!.id),
      items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
      address: SAMPLE_ADDRESSES[0]!,
      paymentMethod: "Efectivo",
      channel: "web",
      actor: "cliente",
    });
    assert.ok(result.ok, result.ok ? "" : result.message);
    assert.equal(demo.store.orders.length, before + 1);
  });
});
