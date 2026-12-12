import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";
import {
  DEFAULT_SCHEDULE_SETTINGS,
  describeNowAr,
  describeScheduled,
  describeScheduledAbsolute,
  describeScheduledBadge,
  elapsedForLate,
  isMissingScheduledColumn,
  isWaitingToStart,
  orderClockStart,
  parseScheduledInput,
  scheduleNote,
  scheduleSettingsFrom,
  scheduleState,
  validateSchedule,
} from "../src/lib/scheduling.ts";
import { dePedido, dePreparar } from "../src/lib/notificaciones/armado.ts";
import { parseQuoteArgs, renderCashConfirmation, renderPaymentMessage, renderQuoteSummary } from "../workers/whatsapp-bot/src/orders/flow.ts";
import { elapsedTone } from "../src/lib/orders.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { confirmOrder, quoteOrder } = await import("../src/lib/agent/order-actions.ts");
import type { OrderActionDeps } from "../src/lib/agent/order-actions.ts";

// «Ahora» = martes 20/10/2026 12:00 en Argentina (15:00 UTC). Horario de atención 10:00 a 23:00 todos los días.
const NOW = new Date("2026-10-20T15:00:00.000Z");
const HOURS = { open: "10:00", close: "23:00", days: [0, 1, 2, 3, 4, 5, 6] };

describe("parseScheduledInput", () => {
  it("sin zona es hora de Argentina (UTC-3)", () => {
    assert.equal(parseScheduledInput("2026-10-20T21:30")?.toISOString(), "2026-10-21T00:30:00.000Z");
    assert.equal(parseScheduledInput("2026-10-20 13:00")?.toISOString(), "2026-10-20T16:00:00.000Z");
  });

  it("con zona explícita la respeta", () => {
    assert.equal(parseScheduledInput("2026-10-20T21:30:00Z")?.toISOString(), "2026-10-20T21:30:00.000Z");
    assert.equal(parseScheduledInput("2026-10-20T21:30-03:00")?.toISOString(), "2026-10-21T00:30:00.000Z");
  });

  it("rechaza texto, horas y fechas imposibles", () => {
    for (const bad of ["mañana a las 13", "", "2026-10-20", "2026-10-20T25:00", "2026-02-31T10:00", "2026-13-01T10:00"]) {
      assert.equal(parseScheduledInput(bad), null, bad);
    }
  });
});

describe("validateSchedule", () => {
  it("acepta una hora de hoy dentro del horario", () => {
    const out = validateSchedule("2026-10-20T21:30", NOW, HOURS);
    assert.deepEqual(out, { ok: true, scheduledFor: "2026-10-21T00:30:00.000Z", text: "hoy a las 21:30" });
  });

  it("mañana y día de semana se dicen con el día", () => {
    const tomorrow = validateSchedule("2026-10-21T13:00", NOW, HOURS);
    assert.equal(tomorrow.ok && tomorrow.text, "mañana a las 13:00");
    const friday = validateSchedule("2026-10-23T13:00", NOW, HOURS);
    assert.equal(friday.ok && friday.text, "viernes 23/10 a las 13:00");
  });

  it("exige la anticipación mínima", () => {
    const soon = validateSchedule("2026-10-20T12:20", NOW, HOURS);
    assert.equal(soon.ok, false);
    assert.equal(!soon.ok && soon.code, "too_soon");
    assert.equal(validateSchedule("2026-10-20T12:30", NOW, HOURS).ok, true);
    // La anticipación es configurable.
    assert.equal(validateSchedule("2026-10-20T12:50", NOW, HOURS, { ...DEFAULT_SCHEDULE_SETTINGS, minLeadMin: 60 }).ok, false);
  });

  it("no pasa del máximo de días", () => {
    const far = validateSchedule("2026-11-05T13:00", NOW, HOURS);
    assert.equal(!far.ok && far.code, "too_far");
    assert.equal(validateSchedule("2026-10-27T11:00", NOW, HOURS).ok, true);
  });

  it("rechaza horas fuera del horario de atención y días cerrados", () => {
    assert.equal(!validateSchedule("2026-10-20T23:30", NOW, HOURS).ok && "closed", "closed");
    assert.equal(!validateSchedule("2026-10-21T08:00", NOW, HOURS).ok && "closed", "closed");
    // 21/10/2026 es miércoles (3): si no abre los miércoles, no se puede.
    const noWed = { ...HOURS, days: [0, 1, 2, 4, 5, 6] };
    assert.equal(!validateSchedule("2026-10-21T13:00", NOW, noWed).ok && "closed", "closed");
    assert.equal(validateSchedule("2026-10-22T13:00", NOW, noWed).ok, true);
  });

  it("horario que cruza la medianoche", () => {
    const night = { open: "18:00", close: "02:00" };
    assert.equal(validateSchedule("2026-10-21T01:00", NOW, night).ok, true);
    assert.equal(validateSchedule("2026-10-21T04:00", NOW, night).ok, false);
  });

  it("texto que no es una hora: invalid", () => {
    const out = validateSchedule("a las nueve", NOW, HOURS);
    assert.equal(!out.ok && out.code, "invalid");
  });
});

describe("textos de la hora", () => {
  it("describe hoy, mañana y otro día", () => {
    assert.equal(describeScheduled("2026-10-21T00:30:00.000Z", NOW), "hoy a las 21:30");
    assert.equal(describeScheduled("2026-10-21T16:00:00.000Z", NOW), "mañana a las 13:00");
    assert.equal(describeScheduledAbsolute("2026-10-21T16:00:00.000Z"), "mié 21/10 13:00");
    assert.equal(describeScheduledBadge("2026-10-21T00:30:00.000Z", NOW), "21:30");
    assert.equal(describeScheduledBadge("2026-10-23T16:00:00.000Z", NOW), "vie 23/10 13:00");
    assert.equal(scheduleNote("2026-10-21T00:30:00.000Z"), "PROGRAMADO mar 20/10 21:30");
    assert.equal(describeNowAr(NOW), "martes 20/10/2026, 12:00");
  });
});

describe("scheduleSettingsFrom", () => {
  it("valores por defecto y configurables", () => {
    assert.deepEqual(scheduleSettingsFrom({}), { minLeadMin: 30, maxDays: 7, prepLeadMin: 45 });
    assert.deepEqual(scheduleSettingsFrom({ programados_anticipacion_min: "60", programados_max_dias: 3, programados_aviso_min: 20 }), { minLeadMin: 60, maxDays: 3, prepLeadMin: 20 });
    assert.deepEqual(scheduleSettingsFrom({ programados_anticipacion_min: -5, programados_max_dias: "x" }), { minLeadMin: 30, maxDays: 7, prepLeadMin: 45 });
  });
});

describe("estado en el tablero", () => {
  const at = "2026-10-21T00:30:00.000Z"; // hoy 21:30 AR
  const order = { scheduled_for: at, created_at: NOW.toISOString() };

  it("espera, prepara y vence según la hora", () => {
    const t = (iso: string) => Date.parse(iso);
    assert.equal(scheduleState(order, t("2026-10-20T20:00:00Z"), 45), "waiting");
    assert.equal(scheduleState(order, t("2026-10-20T23:50:00Z"), 45), "prepare");
    assert.equal(scheduleState(order, t("2026-10-21T00:31:00Z"), 45), "due");
    assert.equal(scheduleState({}, t("2026-10-21T00:31:00Z"), 45), "none");
  });

  it("no cuenta como demorado hasta su hora de preparación", () => {
    const late = (o: { scheduled_for?: string | null; created_at: string }, nowMs: number) => {
      const elapsed = elapsedForLate(o, nowMs, 45);
      return elapsed !== null && elapsedTone(elapsed) === "late";
    };
    // Entró hace 8 horas pero programado para dentro de 1 h: no está demorado.
    const later = Date.parse("2026-10-20T20:00:00Z");
    assert.equal(isWaitingToStart(order, later, 45), true);
    assert.equal(late(order, later), false);
    // 30 minutos después de empezar a prepararlo (23:45Z) ya es demorado (>= 25 min).
    assert.equal(late(order, Date.parse("2026-10-21T00:05:00Z")), false);
    assert.equal(late(order, Date.parse("2026-10-21T00:45:00Z")), true);
    // Un pedido normal sigue contando desde que entró.
    assert.equal(late({ created_at: NOW.toISOString() }, later), true);
  });

  it("el contador arranca en la ventana de preparación, o al entrar si ya estaba dentro", () => {
    assert.equal(orderClockStart(order, 45), Date.parse("2026-10-20T23:45:00Z"));
    const lastMinute = { scheduled_for: at, created_at: "2026-10-21T00:10:00.000Z" };
    assert.equal(orderClockStart(lastMinute, 45), Date.parse("2026-10-21T00:10:00.000Z"));
    assert.equal(orderClockStart({ created_at: NOW.toISOString() }, 45), NOW.getTime());
  });
});

describe("avisos de la campana", () => {
  it("pedido programado y aviso de preparación", () => {
    const nuevo = dePedido({ id: "abcdef12-0000", clientName: "Ana", total: 5000, createdAt: NOW.toISOString(), programadoPara: "21:30" });
    assert.equal(nuevo.titulo, "Pedido programado #ABCDEF12 para 21:30");
    const preparar = dePreparar({ id: "abcdef12-0000", clientName: "Ana", programadoPara: "21:30", desde: NOW.toISOString(), vencido: false });
    assert.equal(preparar.tipo, "programado");
    assert.match(preparar.titulo, /Empezá a preparar/);
    assert.match(dePreparar({ id: "abcdef12-0000", clientName: null, programadoPara: "21:30", desde: NOW.toISOString(), vencido: true }).titulo, /Ya es la hora/);
  });
});

describe("mensajes del bot", () => {
  const base = { lines: [{ name: "Muzza", qty: 2, price: 9000 }], subtotal: 18000, delivery_fee: 600, total: 18600, resolved_address: "Av. Corrientes 1234", points: 0, scheduled_text: "hoy a las 21:30" };

  it("el resumen muestra la hora exacta en envío y en retiro", () => {
    const delivery = renderQuoteSummary(base);
    assert.match(delivery ?? "", /Programado para: hoy a las 21:30/);
    const pickup = renderQuoteSummary({ ...base, fulfillment: "pickup" }, undefined, 30);
    assert.match(pickup ?? "", /Programado para: hoy a las 21:30/);
    assert.doesNotMatch(pickup ?? "", /Demora estimada/);
    assert.doesNotMatch(renderQuoteSummary({ ...base, scheduled_text: undefined }) ?? "", /Programado/);
  });

  it("la confirmación en efectivo y el link de pago dicen la hora", () => {
    assert.match(renderCashConfirmation("#A1", 18600, 30, false, undefined, "mañana a las 13:00"), /Quedó programado para mañana a las 13:00\./);
    assert.doesNotMatch(renderCashConfirmation("#A1", 18600, 30, false, undefined, "mañana a las 13:00"), /Demora estimada/);
    assert.match(renderCashConfirmation("#A1", 18600, 30), /Demora estimada/);
    assert.match(renderPaymentMessage("https://pago.test/x", 18600, "hoy a las 21:30"), /Queda programado para hoy a las 21:30\./);
  });

  it("quote_order acepta scheduled_for como texto y rechaza otros tipos", () => {
    const item = { product_id: "00000000-0000-4000-8000-000000000001", qty: 1 };
    assert.equal(parseQuoteArgs({ items: [item], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T21:30" })?.scheduled_for, "2026-10-20T21:30");
    assert.equal(parseQuoteArgs({ items: [item], address: "Av. Corrientes 1234", scheduled_for: 5 }), null);
    assert.equal(parseQuoteArgs({ items: [item], address: "Av. Corrientes 1234", scheduled_for: "ya" }), null);
    assert.equal(parseQuoteArgs({ items: [item], address: "Av. Corrientes 1234" })?.scheduled_for, undefined);
  });
});

const NEAR = { label: "1234, Avenida Corrientes, San Nicolás, CABA", lat: -34.6037, lng: -58.3816 };
const fakeGateway = { createCheckout: async () => ({ id: "pref-1", url: "https://pago.test/abc" }) } as never;

function newDemo(open: string, close: string): DemoDb {
  return createDemoDb((s) => {
    setConfig(s, "horario_apertura", open);
    setConfig(s, "horario_cierre", close);
    s.wa_conversations.push({
      id: crypto.randomUUID(), client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {}, human_takeover: false,
      last_inbound_at: null, updated_at: NOW.toISOString(), created_at: NOW.toISOString(),
    });
  });
}

const depsFor = (demo: DemoDb, messageId: string): OrderActionDeps => ({
  db: demo.db, conversation: demo.store.wa_conversations[0] as never, messageId, dryRun: false, now: () => NOW,
  geocode: async () => [NEAR], gateway: () => fakeGateway,
});

const productId = (demo: DemoDb) => String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id);

describe("quoteOrder / confirmOrder programados", () => {
  // El local abre de 10:00 a 11:00: a las 12:00 (ahora) está cerrado, y un pedido normal se rechaza.
  it("con el local cerrado ahora, se puede programar para una hora dentro del horario", async () => {
    const demo = newDemo("10:00", "11:00");
    const input = { items: [{ product_id: productId(demo), qty: 1 }], address: "Av. Corrientes 1234" };
    assert.equal((await quoteOrder(depsFor(demo, "m1"), input) as { code?: string }).code, "closed");

    const out = await quoteOrder(depsFor(demo, "m2"), { ...input, scheduled_for: "2026-10-21T10:30" }) as { scheduled_for?: string; scheduled_text?: string; error?: string };
    assert.equal(out.error, undefined);
    assert.equal(out.scheduled_for, "2026-10-21T13:30:00.000Z");
    assert.equal(out.scheduled_text, "mañana a las 10:30");
    assert.equal((demo.store.wa_conversations[0]!.state as { draft: { scheduledFor: string } }).draft.scheduledFor, "2026-10-21T13:30:00.000Z");
  });

  it("rechaza una hora fuera del horario o sin anticipación, con código schedule_invalid", async () => {
    const demo = newDemo("10:00", "11:00");
    const input = { items: [{ product_id: productId(demo), qty: 1 }], address: "Av. Corrientes 1234" };
    for (const scheduled_for of ["2026-10-21T21:30", "2026-10-20T10:30", "mañana"]) {
      const out = await quoteOrder(depsFor(demo, "m1"), { ...input, scheduled_for });
      assert.equal((out as { code?: string }).code, "schedule_invalid", scheduled_for);
    }
    assert.equal((demo.store.wa_conversations[0]!.state as { draft?: unknown }).draft, undefined);
  });

  it("confirmar en efectivo crea el pedido con scheduled_for y la hora en las notas", async () => {
    const demo = newDemo("10:00", "23:00");
    const input = { items: [{ product_id: productId(demo), qty: 1 }], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T21:30", notes: "sin cebolla" };
    const quote = await quoteOrder(depsFor(demo, "m1"), input) as { error?: string };
    assert.equal(quote.error, undefined);
    const out = await confirmOrder(depsFor(demo, "m2"), { payment_method: "Efectivo" }) as { ok?: boolean; scheduled_text?: string; error?: string };
    assert.equal(out.error, undefined);
    assert.equal(out.scheduled_text, "hoy a las 21:30");
    const row = demo.store.orders.at(-1) as { scheduled_for?: string; notes?: string };
    assert.equal(row.scheduled_for, "2026-10-21T00:30:00.000Z");
    assert.equal(row.notes, "PROGRAMADO mar 20/10 21:30 · sin cebolla");
  });

  it("un pedido normal no escribe scheduled_for", async () => {
    const demo = newDemo("10:00", "23:00");
    await quoteOrder(depsFor(demo, "m1"), { items: [{ product_id: productId(demo), qty: 1 }], address: "Av. Corrientes 1234" });
    await confirmOrder(depsFor(demo, "m2"), { payment_method: "Efectivo" });
    const row = demo.store.orders.at(-1) as Record<string, unknown>;
    assert.equal("scheduled_for" in row, false);
  });

  it("al confirmar se revalida: si se quedó sin anticipación, no se crea", async () => {
    const demo = newDemo("10:00", "23:00");
    const before = demo.store.orders.length;
    await quoteOrder(depsFor(demo, "m1"), { items: [{ product_id: productId(demo), qty: 1 }], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T12:40" });
    const later = { ...depsFor(demo, "m2"), now: () => new Date(NOW.getTime() + 20 * 60_000) };
    const out = await confirmOrder(later, { payment_method: "Efectivo" }) as { code?: string };
    assert.equal(out.code, "schedule_invalid");
    assert.equal(demo.store.orders.length, before);
  });

  it("Mercado Pago exige anticipación mínima + 30 min (el link dura 30); efectivo no", async () => {
    const demo = newDemo("10:00", "23:00");
    const item = { product_id: productId(demo), qty: 1 };
    // 12:40 = 40 min adelante: alcanza para efectivo (30) pero no para Mercado Pago (30 + 30).
    await quoteOrder(depsFor(demo, "m1"), { items: [item], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T12:40" });
    const mp = await confirmOrder(depsFor(demo, "m2"), { payment_method: "Mercado Pago" }) as { code?: string; error?: string };
    assert.equal(mp.code, "schedule_invalid");
    assert.match(mp.error ?? "", /60 minutos/);
    // El borrador sigue: puede pagar en efectivo con otro mensaje.
    const cash = await confirmOrder(depsFor(demo, "m3"), { payment_method: "Efectivo" }) as { error?: string };
    assert.equal(cash.error, undefined);
    // 13:30 = 90 min adelante: Mercado Pago abre el link.
    await quoteOrder(depsFor(demo, "m4"), { items: [item], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T13:30" });
    const ok = await confirmOrder(depsFor(demo, "m5"), { payment_method: "Mercado Pago" }) as { awaiting_payment?: boolean; scheduled_text?: string };
    assert.equal(ok.awaiting_payment, true);
    assert.equal(ok.scheduled_text, "hoy a las 13:30");
  });

  it("un programado pagado con la hora ya vencida se crea igual, con nota de atención inmediata", async () => {
    const { settlePayment } = await import("../src/lib/payments/intents.ts");
    const demo = newDemo("10:00", "23:00");
    const item = { product_id: productId(demo), qty: 1 };
    // La hora (2026-10-20 13:30 AR) ya pasó respecto del reloj real: el pago llega «tarde».
    await quoteOrder(depsFor(demo, "m1"), { items: [item], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T13:30" });
    await confirmOrder(depsFor(demo, "m2"), { payment_method: "Mercado Pago" });
    const intent = demo.store.payment_intents.at(-1) as { id: string; total: number };
    const out = await settlePayment(demo.db, fakeGateway, intent.id, { id: 1, status: "approved", transaction_amount: Number(intent.total), currency_id: "ARS", external_reference: intent.id });
    assert.equal(out.ok, true);
    const row = demo.store.orders.at(-1) as { notes: string; scheduled_for: string };
    assert.match(row.notes, /^ATENCIÓN INMEDIATA/);
    assert.equal(row.scheduled_for, "2026-10-20T16:30:00.000Z");
    assert.ok(demo.store.order_events.some((e) => (e as { event: string }).event === "programado_vencido"));
  });

  it("las notas de un pedido inmediato no se truncan; las de un programado conservan hora y pago con saldo", async () => {
    const demo = newDemo("10:00", "23:00");
    const item = { product_id: productId(demo), qty: 1 };
    const long = "a".repeat(300);
    await quoteOrder(depsFor(demo, "m1"), { items: [item], address: "Av. Corrientes 1234" });
    await confirmOrder(depsFor(demo, "m2"), { payment_method: "Efectivo", notes: long });
    assert.equal((demo.store.orders.at(-1) as { notes: string }).notes, long);

    await quoteOrder(depsFor(demo, "m3"), { items: [item], address: "Av. Corrientes 1234", scheduled_for: "2026-10-20T21:30" });
    await confirmOrder(depsFor(demo, "m4"), { payment_method: "Efectivo", notes: long });
    const notes = (demo.store.orders.at(-1) as { notes: string }).notes;
    assert.ok(notes.length <= 300);
    assert.match(notes, /^PROGRAMADO mar 20\/10 21:30 · a+$/);
  });
});

describe("tolerancia a que la migración 0036 todavía no esté aplicada", () => {
  it("isMissingScheduledColumn reconoce los errores de columna ausente y nada más", () => {
    assert.equal(isMissingScheduledColumn(new Error("no such column: scheduled_for")), true);
    assert.equal(isMissingScheduledColumn(new Error("columna desconocida orders.scheduled_for")), true);
    assert.equal(isMissingScheduledColumn({ message: "no such column: x" }), false);
    assert.equal(isMissingScheduledColumn(new Error("database is locked")), false);
    assert.equal(isMissingScheduledColumn(null), false);
  });

  it("parseScheduledInput limita las zonas a ±14 h", () => {
    assert.equal(parseScheduledInput("2026-10-20T21:30+15:00"), null);
    assert.equal(parseScheduledInput("2026-10-20T21:30-03:60"), null);
    assert.equal(parseScheduledInput("2026-10-20T21:30+14:30"), null);
    assert.ok(parseScheduledInput("2026-10-20T21:30+14:00"));
    assert.equal(parseScheduledInput("26-10-20T21:30"), null);
  });

  it("listRetryable: sin la columna manda los pedidos inmediatos como antes", async () => {
    const { listRetryable } = await import("../workers/fudo-gateway/src/db.ts");
    const db = createTestDb();
    db.raw.exec("DROP INDEX orders_scheduled_idx; ALTER TABLE orders DROP COLUMN scheduled_for;");
    db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, created_at, fudo_sync_status) VALUES ('a', 'Recibidos', 'x', 100, '2026-10-20T13:00:00.000Z', 'pending')").run();
    assert.deepEqual(await listRetryable({ DB: db }, 20, Date.parse("2026-10-20T14:00:00.000Z")), ["a"]);
  });

  it("listRetryable: 30 programados lejanos no tapan a un pedido inmediato más nuevo", async () => {
    const { listRetryable } = await import("../workers/fudo-gateway/src/db.ts");
    const db = createTestDb();
    const insert = db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, created_at, fudo_sync_status, scheduled_for) VALUES (?, 'Recibidos', 'x', 100, ?, 'pending', ?)");
    for (let i = 0; i < 30; i++) insert.run(`lejano${i}`, `2026-10-20T0${i % 9}:00:00.000Z`, "2026-10-25T20:00:00.000Z");
    insert.run("inmediato", "2026-10-20T13:00:00.000Z", null);
    assert.deepEqual(await listRetryable({ DB: db }, 5, Date.parse("2026-10-20T14:00:00.000Z")), ["inmediato"]);
  });

  it("analista: un programado que espera no cuenta como abierto hace mucho ni como pendiente de Fudo", async () => {
    const { orderHealth } = await import("../src/lib/data/analyst.ts");
    const { systemActor } = await import("../src/lib/data/actor.ts");
    const db = createTestDb();
    const insert = db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, created_at, fudo_sync_status, scheduled_for) VALUES (?, 'Recibidos', 'x', 100, ?, 'pending', ?)");
    insert.run("espera", "2026-10-20T08:00:00.000Z", "2026-10-21T00:30:00.000Z");
    insert.run("viejo", "2026-10-20T08:00:00.000Z", null);
    const w = { from: "2026-10-19T03:00:00.000Z", to: "2026-10-21T03:00:00.000Z" };
    const health = await orderHealth(db, systemActor("test"), w, NOW);
    assert.equal(health.stuckOpen, 1);
    assert.equal(health.fudoSync.pending, 1);
    // Sin la columna el análisis sigue funcionando y cuenta ambos.
    db.raw.exec("DROP INDEX orders_scheduled_idx; ALTER TABLE orders DROP COLUMN scheduled_for;");
    const legacy = await orderHealth(db, systemActor("test"), w, NOW);
    assert.equal(legacy.stuckOpen, 2);
  });

  it("mapeo Fudo: un programado que espera no es «trabado»", async () => {
    const { countSkippedOrders } = await import("../src/lib/fudo/mapping.ts");
    const { db, store } = createDemoDb();
    store.orders.length = 0;
    const base = { fudo_sync_status: "pending", fudo_error: null, fudo_order_id: null, fudo_attempts: 0, created_at: new Date(NOW.getTime() - 3 * 3600_000).toISOString() };
    store.orders.push(
      { ...base, id: "espera", scheduled_for: new Date(NOW.getTime() + 5 * 3600_000).toISOString() },
      { ...base, id: "ventana", scheduled_for: new Date(NOW.getTime() + 10 * 60_000).toISOString() },
      { ...base, id: "inmediato" },
    );
    const s = await countSkippedOrders(db, NOW.getTime());
    // «espera» queda afuera; «ventana» (entra en los 45 min) e «inmediato» siguen trabados.
    assert.equal(s.stuck, 2);
  });
});
