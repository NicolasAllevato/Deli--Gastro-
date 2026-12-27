/** Puntos y canje en el bot: herramienta get_points, reward_id, plantillas fijas y la diferencia con el saldo a favor. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createOrdersClient, type OrderResponse, type OrdersClient } from "../workers/whatsapp-bot/src/orders/client.ts";
import {
  accountRequiredReply, relinkRequiredReply, chosenPayment, claimsPointsBalance, coveredBy, coversAll, errorReply, imitatesTemplate, newOrderState, parseQuoteArgs, pendingOperation, pendingThread,
  renderCashConfirmation, renderPoints, renderQuoteSummary, rewardFailedReply, runPoints, runQuote, type OrderTurn,
} from "../workers/whatsapp-bot/src/orders/flow.ts";
import { toolsFor } from "../workers/whatsapp-bot/src/bot/tools.ts";
import { asksCredit, CREDIT_REPLY, SAFE_FALLBACK, threadStep } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { toolsForIntent } from "../workers/whatsapp-bot/src/guardrails.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { testChatTurn } from "../workers/whatsapp-bot/src/bot/test-chat.ts";

const PID = "11111111-1111-4111-8111-111111111111";
const POINTS_DATA = {
  ok: true,
  points: 180,
  tier: "Plata",
  rewards: [
    { id: "postre", name: "Postre gratis", description: "Cualquier postre del menú", points_cost: 200, affordable: false },
    { id: "bebida", name: "Bebida gratis", description: "Bebida de hasta $4.000", points_cost: 150, affordable: true },
    { id: "descuento", name: "10% de descuento", description: "En tu próximo pedido", points_cost: 100, affordable: true },
  ],
};
const QUOTE_DATA = {
  lines: [{ name: "Hamburguesa Clásica", qty: 1, price: 8500 }],
  subtotal: 8500, delivery_fee: 600, total: 7250, credit_applied: 1000, points: 85, resolved_address: "1234, Avenida Corrientes, CABA",
  reward: { id: "descuento", name: "10% de descuento", discount: 850, points_cost: 100 },
};

function turn(over: Partial<OrdersClient> = {}, extra: Partial<OrderTurn> = {}): { t: OrderTurn; sent: unknown[] } {
  const sent: unknown[] = [];
  const client = {
    quote: async (body: unknown) => { sent.push(body); return { ok: true, status: 200, data: QUOTE_DATA } as OrderResponse; },
    confirm: async () => { throw new Error("no"); },
    cancel: async () => { throw new Error("no"); },
    status: async () => { throw new Error("no"); },
    ...over,
  } as OrdersClient;
  const t: OrderTurn = {
    client, repo: { menu: async () => [] } as never, conversation: { id: "c1", phone: "5491155550101", clientId: null, displayName: null, humanTakeover: false },
    inboundWamid: "w1", inboundText: "quiero una hamburguesa, canjeo el 10%", hasAudio: false, lastBotMessage: null,
    appUrl: "https://pedidos.test", hours: { open: "11:00", close: "23:00" }, state: newOrderState(), ...extra,
  };
  return { t, sent };
}

describe("quote_order con reward_id", () => {
  const base = { items: [{ product_id: PID, qty: 1 }], address: "Corrientes 1234" };

  it("solo acepta los ids de las recompensas", () => {
    assert.equal(parseQuoteArgs({ ...base, reward_id: "bebida" })?.reward_id, "bebida");
    assert.equal(parseQuoteArgs({ ...base, reward_id: "gratis" }), null);
    assert.equal(parseQuoteArgs({ ...base, rewardId: "bebida" }), null);
    assert.equal(parseQuoteArgs(base)?.reward_id, undefined);
  });

  it("el esquema de la herramienta lleva el enum y su descripción pide mantener el canje y no inventar saldos", () => {
    const tool = toolsFor("pedido_nuevo", {} as never, turn().t.conversation, settingsFromConfig({}), Date.now, turn().t).find((x) => x.name === "quote_order")!;
    const reward = (tool.parameters as { properties: Record<string, { enum?: string[] }> }).properties.reward_id;
    assert.deepEqual(reward?.enum, ["postre", "bebida", "descuento"]);
    assert.match(tool.description, /solo si el cliente pide canjear/);
    assert.match(tool.description, /Nunca inventes saldos/);
  });

  it("manda reward_id a la app y nada más sobre puntos", async () => {
    const { t, sent } = turn();
    await runQuote(t, { ...base, reward_id: "descuento" });
    assert.equal((sent[0] as { reward_id?: string }).reward_id, "descuento");
    assert.deepEqual(Object.keys(sent[0] as object).filter((k) => /point|reward|saldo/i.test(k)), ["reward_id"]);
    await runQuote(turn().t, base);
  });

  it("una cotización sin reward_id no manda el campo", async () => {
    const { t, sent } = turn();
    await runQuote(t, base);
    assert.equal("reward_id" in (sent[0] as object), false);
  });
});

describe("resumen con canje", () => {
  it("envío: la línea del canje va antes del saldo a favor y del total", () => {
    const text = renderQuoteSummary(QUOTE_DATA, "Corrientes 1234")!;
    const lines = text.split("\n");
    const at = (prefix: string) => lines.findIndex((l) => l.startsWith(prefix) || l.startsWith(`*${prefix}`));
    assert.ok(lines.includes("Canje: 10% de descuento (100 puntos): −$850"));
    assert.ok(at("Envío") < at("Canje") && at("Canje") < at("Saldo a favor") && at("Saldo a favor") < at("Total"));
  });

  it("retiro: también", () => {
    const text = renderQuoteSummary({ ...QUOTE_DATA, fulfillment: "pickup", delivery_fee: 0, total: 6650, resolved_address: "" }, undefined, null)!;
    const lines = text.split("\n");
    assert.ok(lines.indexOf("Subtotal: $8.500") < lines.findIndex((l) => l.startsWith("Canje:")));
    assert.ok(lines.findIndex((l) => l.startsWith("Canje:")) < lines.findIndex((l) => l.startsWith("Saldo a favor")));
  });

  it("sin canje, o con un canje que no descuenta, no hay línea", () => {
    const { reward: _reward, ...plain } = QUOTE_DATA;
    assert.doesNotMatch(renderQuoteSummary(plain, "Corrientes 1234")!, /Canje/);
    assert.doesNotMatch(renderQuoteSummary({ ...QUOTE_DATA, reward: { ...QUOTE_DATA.reward, discount: 0 } }, "Corrientes 1234")!, /Canje/);
  });

  it("si el canje y el saldo cubren todo, la plantilla lo dice con verdad", () => {
    const text = renderQuoteSummary({ ...QUOTE_DATA, total: 0 }, "Corrientes 1234")!;
    assert.match(text, /Tu canje y tu saldo a favor cubren todo el pedido\./);
  });
});

describe("get_points", () => {
  it("la plantilla usa los números del servidor y marca lo que alcanza", () => {
    const text = renderPoints(POINTS_DATA)!;
    assert.match(text, /^Tus puntos: 180 \(nivel Plata\)/);
    assert.match(text, /Postre gratis \(200 puntos\): Cualquier postre del menú — te faltan 20/);
    assert.match(text, /Bebida gratis \(150 puntos\).*te alcanza ✅/);
    assert.match(text, /decime qué querés pedir/);
  });

  it("sin que alcance ninguna, no invita a canjear", () => {
    const poor = { ...POINTS_DATA, points: 10, rewards: POINTS_DATA.rewards.map((r) => ({ ...r, affordable: false })) };
    assert.doesNotMatch(renderPoints(poor)!, /canjear uno/);
  });

  it("una respuesta con otra forma no se muestra", () => {
    assert.equal(renderPoints({ ok: true }), null);
    assert.equal(renderPoints({ points: 5, rewards: [{ name: 3 }] }), null);
  });

  it("la respuesta al cliente es la plantilla y el modelo recibe una nota sin saldos", async () => {
    const { t } = turn({ points: async () => ({ ok: true, status: 200, data: POINTS_DATA }) });
    const out = (await runPoints(t)) as { ok: boolean; note: string };
    assert.equal(t.state.fixedReply, renderPoints(POINTS_DATA));
    assert.equal(out.ok, true);
    assert.doesNotMatch(JSON.stringify(out), /180/);
  });

  it("account_required: plantilla con el link de registro firmado y el flujo de vinculación, sin prometer puntos", async () => {
    const { t } = turn(
      { points: async () => ({ ok: false, kind: "api", status: 403, code: "account_required", error: "x" }) },
      { signupLink: async () => "https://pedidos.test/registro?wa=TOKEN" },
    );
    await runPoints(t);
    assert.match(t.state.fixedReply!, /https:\/\/pedidos\.test\/registro\?wa=TOKEN/);
    assert.match(t.state.fixedReply!, /Vincular mi cuenta: CÓDIGO/);
    assert.doesNotMatch(t.state.fixedReply!, /\d+ puntos/);
  });

  it("relink_required: plantilla fija con el ingreso al perfil (no el registro), puntos guardados y el código de vinculación", async () => {
    const { t } = turn({ points: async () => ({ ok: false, kind: "api", status: 403, code: "relink_required", error: "x" }) });
    await runPoints(t);
    assert.match(t.state.fixedReply!, /180 días/);
    assert.match(t.state.fixedReply!, /https:\/\/pedidos\.test\/cliente\/perfil/);
    assert.doesNotMatch(t.state.fixedReply!, /registro/);
    assert.match(t.state.fixedReply!, /puntos siguen guardados/);
    assert.match(t.state.fixedReply!, /Vincular mi cuenta: CÓDIGO/);
    assert.equal(t.state.fixedReply, relinkRequiredReply(t));
  });

  it("al cotizar con canje vencido, el cliente recibe la misma plantilla", async () => {
    const { t } = turn({ quote: async () => ({ ok: false, kind: "api", status: 403, code: "relink_required", error: "x" }) });
    await runQuote(t, { items: [{ product_id: PID, qty: 1 }], address: "Corrientes 1234", reward_id: "descuento" });
    assert.match(t.state.fixedReply!, /volver a vincular/);
  });

  it("sin link firmado cae al registro del portal", async () => {
    assert.match(await accountRequiredReply(turn().t), /https:\/\/pedidos\.test\/registro\b/);
  });

  it("la plantilla no contradice el tip: con el link firmado y un celular argentino los puntos pasan a la cuenta", async () => {
    const { t } = turn({}, { signupLink: async () => "https://pedidos.test/registro?wa=abc.def" });
    const text = await accountRequiredReply(t);
    assert.doesNotMatch(text, /Para sumar y canjear/);
    assert.match(text, /van sumando puntos/);
    assert.match(text, /se pasan a tu cuenta/);
  });

  it("sin link firmado, o con un número que no es argentino, no promete que los puntos se pasan", async () => {
    assert.doesNotMatch(await accountRequiredReply(turn().t), /se pasan a tu cuenta/);
    const { t } = turn({}, { signupLink: async () => "https://pedidos.test/registro?wa=abc.def", conversation: { id: "c1", phone: "14155550123", clientId: null, displayName: null, humanTakeover: false } });
    assert.doesNotMatch(await accountRequiredReply(t), /se pasan a tu cuenta/);
  });

  it("al cotizar con canje sin cuenta, el cliente recibe la misma plantilla", async () => {
    const { t } = turn({ quote: async () => ({ ok: false, kind: "api", status: 403, code: "account_required", error: "x" }) });
    await runQuote(t, { items: [{ product_id: PID, qty: 1 }], address: "Corrientes 1234", reward_id: "descuento" });
    assert.match(t.state.fixedReply!, /cuenta con este WhatsApp vinculado/);
  });

  it("un canje inválido llega con el texto de la app", () => {
    const failure = { ok: false as const, kind: "api" as const, status: 422, code: "reward_invalid", error: "No te alcanzan los puntos para este canje." };
    assert.match(errorReply(failure, "https://pedidos.test"), /^No te alcanzan los puntos para este canje\./);
  });

  it("cliente viejo de la app sin la operación: el modelo recibe un error y no inventa", async () => {
    const { t } = turn();
    const out = (await runPoints(t)) as { ok: boolean };
    assert.equal(out.ok, false);
    assert.equal(t.state.fixedReply, null);
  });

  it("el cliente HTTP firma /api/internal/bot/points", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => { calls.push(url); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }) as unknown as typeof fetch;
    await createOrdersClient({ baseUrl: "https://app.test", secret: "s".repeat(40), fetchImpl }).points!({ conversationId: "c", inboundWamid: "w" });
    assert.deepEqual(calls, ["https://app.test/api/internal/bot/points"]);
  });
});

describe("el modelo no escribe saldos", () => {
  it("un saldo personal se detecta", () => {
    for (const text of ["Tenés 230 puntos acumulados", "Tu saldo es de 230 puntos", "tu saldo de puntos es de 230", "Tus puntos: 230", "Tenés 230 puntos para canjear", "Te quedan 50 puntos"]) {
      assert.equal(claimsPointsBalance(text), true, text);
    }
  });

  it("las explicaciones del programa pasan", () => {
    for (const text of [
      "Tenés que juntar 100 puntos para canjear el 10%",
      "Acumulás 10 puntos por cada pedido",
      "Cada $1000 acumulás 10 puntos",
      "Con la promo tenés 2 puntos extra",
      "Con 200 puntos canjeás un postre gratis",
    ]) assert.equal(claimsPointsBalance(text), false, text);
  });

  it("ya no se confunde con una plantilla de pedido, y el respaldo es propio de puntos", () => {
    assert.equal(imitatesTemplate("Tenés 230 puntos"), false);
    assert.match(SAFE_FALLBACK.points, /mis puntos/);
    assert.doesNotMatch(SAFE_FALLBACK.points, /pedir|dirección/);
  });
});

describe("total $0 cubierto por el canje", () => {
  const free = { ...QUOTE_DATA, fulfillment: "pickup", delivery_fee: 0, subtotal: 1500, total: 0, credit_applied: 0, resolved_address: "", reward: { id: "bebida", name: "Bebida gratis", discount: 1500, points_cost: 150 } };

  it("no pregunta el medio de pago: el SÍ confirma directo", () => {
    const text = renderQuoteSummary(free, undefined, null)!;
    assert.match(text, /Tu canje cubre todo el pedido\. ¿Lo confirmo\? Respondé SÍ\.$/);
    assert.doesNotMatch(text, /Cómo vas a pagar|saldo a favor/i);
    assert.equal(coversAll(text), true);
    assert.equal(coveredBy(text), "reward");
    assert.equal(chosenPayment(text), "Efectivo");
    assert.equal(pendingOperation(text), "confirm");
  });

  it("envío: lo mismo (el descuento no toca el envío, así que solo un saldo a favor lo deja en $0)", () => {
    const both = renderQuoteSummary({ ...QUOTE_DATA, total: 0, credit_applied: 7750 }, "Corrientes 1234")!;
    assert.match(both, /Tu canje y tu saldo a favor cubren todo el pedido\./);
    assert.equal(coveredBy(both), "both");
  });

  it("solo saldo a favor: la plantilla de siempre", () => {
    const { reward: _r, ...noReward } = QUOTE_DATA;
    const text = renderQuoteSummary({ ...noReward, total: 0 }, "Corrientes 1234")!;
    assert.equal(coveredBy(text), "credit");
  });

  it("la confirmación dice qué lo cubrió y nunca «saldo a favor» si fue solo el canje", () => {
    assert.match(renderCashConfirmation("#A1", 0, 20, true, undefined, undefined, "reward"), /Quedó cubierto con tu canje de puntos\./);
    assert.doesNotMatch(renderCashConfirmation("#A1", 0, 20, true, undefined, undefined, "reward"), /saldo a favor/);
    assert.match(renderCashConfirmation("#A1", 0, 20, false, undefined, undefined, "both"), /canje de puntos y tu saldo a favor/);
    assert.match(renderCashConfirmation("#A1", 0, 20, false, undefined, undefined, "credit"), /Quedó pagado con tu saldo a favor\./);
  });
});

describe("canje rechazado al confirmar", () => {
  const failure = { ok: false as const, kind: "api" as const, status: 422, code: "reward_invalid", error: "No te alcanzan los puntos para este canje: tenés 50 disponibles y necesitás 100." };

  it("explica con los números de la app y ofrece seguir sin canje", () => {
    const text = errorReply(failure, { appUrl: "https://pedidos.test", op: "confirm" });
    assert.match(text, /^No pude aplicar el canje: No te alcanzan los puntos.*tenés 50 disponibles y necesitás 100/);
    assert.match(text, /sin el canje/);
  });

  it("al cotizar ofrece el pedido sin canje", () => {
    assert.match(errorReply(failure, { appUrl: "https://pedidos.test", op: "quote" }), /¿Querés que armemos el pedido sin el canje\?/);
  });

  it("recorrido: el resumen cerrado no se reenvía y un SÍ suelto no repite el error", async () => {
    const summary = "Resumen de tu pedido:\n• 1 x Hamburguesa — $8.500\n*Total: $7.650*\nPago: Efectivo\nPagás al recibir. Respondé SÍ para confirmar.";
    const { t } = turn({ confirm: async () => failure } as never, { lastBotMessage: summary, inboundText: "si", state: newOrderState() });
    const { runConfirm } = await import("../workers/whatsapp-bot/src/orders/flow.ts");
    await runConfirm(t, { payment_method: "Efectivo" });
    const message = t.state.fixedReply!;
    assert.equal(message, rewardFailedReply(failure.error));
    // El historial del bot (más nuevo primero): el hilo quedó cerrado.
    const thread = pendingThread([message, summary]);
    assert.equal(thread.decisive, null);
    assert.equal(pendingOperation(message), null);
    assert.equal(threadStep("si", thread, pendingOperation(thread.decisive)), null);
    // Un SÍ ahora no confirma: no hay nada pendiente y se pide empezar de nuevo.
    const again = turn({ confirm: async () => { throw new Error("no debe confirmar"); } } as never, { lastBotMessage: message, inboundText: "si", state: newOrderState() }).t;
    const out = (await runConfirm(again, { payment_method: "Efectivo" })) as { ok: boolean };
    assert.equal(out.ok, false);
  });

  it("canal sin verificación: texto propio, no el de vincular la cuenta", () => {
    const f = { ok: false as const, kind: "api" as const, status: 409, code: "points_unavailable", error: "El canje de puntos no está disponible en este canal." };
    assert.equal(errorReply(f, "https://pedidos.test"), "El canje de puntos no está disponible en este canal.");
  });
});

describe("puntos reservados", () => {
  it("get_points avisa cuántos están reservados en un pago pendiente", () => {
    const text = renderPoints({ ...POINTS_DATA, points: 80, reserved: 100 })!;
    assert.match(text, /^Tus puntos: 80/);
    assert.match(text, /100 puntos reservados en un pago de Mercado Pago/);
    assert.doesNotMatch(renderPoints({ ...POINTS_DATA, reserved: 0 })!, /reservados/);
  });
});

describe("puntos y saldo a favor", () => {
  it("«saldo de puntos» va a puntos; «saldo a favor» sigue con su respuesta fija", () => {
    assert.equal(asksCredit("¿cuál es mi saldo de puntos?"), false);
    assert.equal(asksCredit("cuántos puntos tengo, mi saldo"), false);
    assert.equal(asksCredit("tengo saldo a favor?"), true);
    assert.equal(asksCredit("cuánto saldo tengo"), true);
    assert.match(CREDIT_REPLY, /saldo a favor/);
  });
});

describe("herramienta por intención y probador", () => {
  it("get_points está en las intenciones de consulta, pedido y estado, no en cancelar ni reclamo", () => {
    for (const intent of ["consulta_local", "consulta_menu", "saludo", "pedido_nuevo", "pedido_datos", "pedido_confirmar", "pedido_estado", "otro"]) assert.ok(toolsForIntent(intent).includes("get_points"), intent);
    for (const intent of ["pedido_cancelar", "humano"]) assert.ok(!toolsForIntent(intent).includes("get_points"), intent);
  });

  it("sin pedidos encendidos no existe", () => {
    const names = toolsFor("pedido_nuevo", {} as never, turn().t.conversation, settingsFromConfig({}), Date.now).map((t) => t.name);
    assert.ok(!names.includes("get_points") && !names.includes("quote_order"));
  });

  it("el probador del admin no tiene pedidos ni cliente: el modelo no ve herramientas de puntos ni de pedidos", async () => {
    const inputs: string[] = [];
    const repo = {
      config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", dias_abierto: [0, 1, 2, 3, 4, 5, 6] }),
      menu: async () => [], zones: async () => [], carta: async () => [], optionGroups: async () => ({}),
      vocabulary: async () => [], searchKnowledge: async () => [], lessons: async () => [],
    } as never;
    const run = (async (_model: string, input: Record<string, unknown>) => {
      if ("response_format" in input) return { response: JSON.stringify({ intent: "consulta_local", confidence: 0.95 }) };
      inputs.push(JSON.stringify(input));
      return { response: "Eso lo vemos desde tu cuenta." };
    }) as never;
    await testChatTurn([{ role: "user", content: "cuantos puntos tengo?" }], { repo, run, appUrl: "https://app.test", log: () => {} });
    assert.ok(inputs.length > 0, "el probador llegó a llamar al modelo");
    assert.ok(inputs.every((i) => i.includes("get_business_info") && !i.includes("get_points") && !i.includes("quote_order")));
  });
});
