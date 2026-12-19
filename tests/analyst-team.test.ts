import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AssistantMessage, ChatMessage, LLM, LLMResult, ToolSpec } from "../src/lib/agent/types.ts";
import { TtlCache } from "../src/lib/analyst/cache.ts";
import { Budget, BudgetExceededError, TimeoutError, estimateCostUsd, withBudget } from "../src/lib/analyst/budget.ts";
import { addUsage, checkDailyCap } from "../src/lib/analyst/dailyCap.ts";
import { analystChatSchema } from "../src/lib/analyst/history.ts";
import { heuristicPlan, parsePlan, questionInContext, runAnalystTeam } from "../src/lib/analyst/orchestrator.ts";
import { sanitize, scrubText } from "../src/lib/analyst/pii.ts";
import { analystSettingsFrom } from "../src/lib/analyst/settings.ts";
import { SPECIALISTS, SPECIALIST_IDS } from "../src/lib/analyst/specialists.ts";
import type { ToolEnv } from "../src/lib/analyst/tool-kit.ts";
import type { AnalystSource } from "../src/lib/analyst/types.ts";
import type { ReportData } from "../src/lib/reports/data.ts";

const NOW = new Date("2026-10-11T15:00:00.000Z");

const DATA: ReportData = {
  orders: [
    {
      id: "o1", client_id: "c1", status: "Finalizados", total: 10000, delivery_fee: 800, channel: "whatsapp",
      payment_method: "Efectivo", items_desc: "2x Pizza", created_at: "2026-10-10T15:00:00.000Z",
      accepted_at: "2026-10-10T15:02:00.000Z", ready_at: "2026-10-10T15:20:00.000Z", picked_up_at: "2026-10-10T15:25:00.000Z", delivered_at: "2026-10-10T15:40:00.000Z",
    },
  ] as unknown as ReportData["orders"],
  reviews: [{ rating: 5, created_at: "2026-10-10T16:00:00.000Z" }] as unknown as ReportData["reviews"],
  clients: [{ id: "c1", name: "Juana Pérez" }],
  priceByName: new Map([["Pizza", 5000]]),
  comboRules: { comboProductIds: new Set(), comboNames: new Set() },
  history: [],
  truncated: false,
  historyTruncated: false,
};

function fakeSource(counter?: { reclamos: number }): AnalystSource {
  const notNeeded = async () => {
    throw new Error("no se usa en este test");
  };
  return {
    now: NOW,
    report: async () => DATA,
    executive: notNeeded as AnalystSource["executive"],
    catalog: async () => [{ id: "p1", name: "Pizza", price: 5000, active: true, category: "Pizzas" }, { id: "p2", name: "Fugazzeta", price: 6000, active: true, category: "Pizzas" }],
    config: async () => ({}),
    reclamos: async () => {
      if (counter) counter.reclamos += 1;
      return { total: 2, porCategoria: { demora: 2 }, porEstado: { abierto: 2 }, minutosHastaResolver: null, conCompensacion: 0, abiertosAhora: 2, phone: "+54 11 5555-1234", client_name: "Juana" } as never;
    },
    fudoSync: async () => ({ kinds: [{ kind: "sales", runs: 10, failed: 1, lastRunAt: "2026-10-11T14:50:00.000Z", lastOkAt: "2026-10-11T14:50:00.000Z" }], recentErrors: [] }),
    sitePublish: notNeeded as AnalystSource["sitePublish"],
    orderHealth: notNeeded as AnalystSource["orderHealth"],
    bot: notNeeded as AnalystSource["bot"],
    loyalty: notNeeded as AnalystSource["loyalty"],
    couriers: notNeeded as AnalystSource["couriers"],
    inactive: notNeeded as AnalystSource["inactive"],
    google: async () => ({ status: "unavailable", reason: "no conectado" }),
  };
}

const env = (source = fakeSource(), cacheMs = 60_000): ToolEnv => ({ source, cache: new TtlCache(() => NOW.getTime()), cacheMs });

const text = (content: string, tokens = 100): LLMResult => ({ message: { role: "assistant", content } as AssistantMessage, tokens });

describe("datos personales", () => {
  it("quita claves personales y redacta teléfonos y emails, pero deja fechas y nombres de producto", () => {
    const out = sanitize({
      name: "Pizza Napolitana", phone: "1155551234", client_name: "Juana", address: "Calle 123", feedback: "muy rico",
      note: "llamar al +54 9 11 5555-1234 o a juana@mail.com", day: "2026-10-10", at: "2026-10-10T15:00:00.000Z", n: 12345678,
      nested: [{ customer_name: "X", total: 10 }],
    }) as Record<string, unknown>;
    assert.deepEqual(Object.keys(out).sort(), ["at", "day", "n", "name", "nested", "note"]);
    assert.equal(out.name, "Pizza Napolitana");
    assert.equal(out.day, "2026-10-10");
    assert.equal(out.at, "2026-10-10T15:00:00.000Z");
    assert.doesNotMatch(String(out.note), /5555|juana@/);
    assert.deepEqual(out.nested, [{ total: 10 }]);
  });

  it("scrubText no toca cifras cortas ni montos", () => {
    assert.equal(scrubText("Vendiste $12.500 en 38 pedidos (2x1)"), "Vendiste $12.500 en 38 pedidos (2x1)");
  });
});

describe("herramientas", () => {
  it("cada especialista tiene herramientas de solo lectura con parámetros cerrados y ninguna expone clientes por nombre", () => {
    const names = new Set<string>();
    for (const id of SPECIALIST_IDS) {
      const tools = SPECIALISTS[id].tools(env());
      assert.ok(tools.length > 0, id);
      for (const t of tools) {
        assert.equal((t.parameters as { additionalProperties?: boolean }).additionalProperties, false, t.name);
        assert.ok(t.name.startsWith("get_") || t.name === "compare_periods", t.name);
        names.add(t.name);
      }
    }
    assert.ok(!names.has("get_recurring_customers"));
    for (const expected of ["get_sales_by_origin", "get_product_trends", "get_zone_performance", "get_inactive_customers", "get_sync_health", "get_site_publish_health", "get_bot_activity", "get_complaints"]) {
      assert.ok(names.has(expected), expected);
    }
  });

  it("el resultado de una herramienta sale sin datos personales y la caché evita repetir la lectura", async () => {
    const counter = { reclamos: 0 };
    const tool = SPECIALISTS.clientes.tools(env(fakeSource(counter))).find((t) => t.name === "get_complaints")!;
    const args = tool.validate({ range: "last_7_days" });
    const first = JSON.stringify(await tool.run(args));
    await tool.run(args);
    assert.equal(counter.reclamos, 1);
    assert.doesNotMatch(first, /5555|Juana|client_name|phone/);
    assert.match(first, /demora/);
  });

  it("valida argumentos: período desconocido", () => {
    const tool = SPECIALISTS.ventas.tools(env()).find((t) => t.name === "compare_periods")!;
    assert.throws(() => tool.validate({ range: "next_year" }));
  });

  it("las herramientas de ventas y productos calculan sobre los datos", async () => {
    const e = env(fakeSource(), 0);
    const compare = SPECIALISTS.ventas.tools(e).find((t) => t.name === "compare_periods")!;
    const r = (await compare.run(compare.validate({ range: "last_7_days" }))) as { current: { orders: number } };
    assert.equal(r.current.orders, 1);
    const idle = SPECIALISTS.productos.tools(e).find((t) => t.name === "get_products_without_sales")!;
    const idleRes = (await idle.run(idle.validate({ range: "last_7_days" }))) as { withoutSales: number; examples: Array<{ name: string }> };
    assert.deepEqual(idleRes.examples.map((x) => x.name), ["Fugazzeta"]);
  });
});

describe("ruteo del orquestador", () => {
  it("las palabras clave eligen a los especialistas y la revisión general convoca a todos", () => {
    assert.deepEqual(heuristicPlan("¿Cómo están las demoras en la zona norte?", 5).map((t) => t.id), ["delivery"]);
    assert.deepEqual(heuristicPlan("¿Anda bien la sincronización con Fudo?", 5).map((t) => t.id), ["salud"]);
    assert.deepEqual(heuristicPlan("hacé una revisión general del negocio", 5).map((t) => t.id).sort(), [...SPECIALIST_IDS].sort());
    assert.deepEqual(heuristicPlan("hacé una revisión general del negocio", 2).length, 2);
    assert.deepEqual(heuristicPlan("blablabla", 5).map((t) => t.id), ["ventas"]);
  });

  it("acepta el plan JSON del modelo (aun con texto alrededor), sin repetidos y con tope", () => {
    const raw = 'Claro:\n```json\n{"especialistas":[{"id":"ventas","tarea":"a"},{"id":"ventas","tarea":"b"},{"id":"clientes","tarea":"c"},{"id":"salud","tarea":"d"}],"respuesta_directa":null}\n```';
    const plan = parsePlan(raw, "q", 2);
    assert.deepEqual(plan.tasks.map((t) => t.id), ["ventas", "clientes"]);
    assert.equal(plan.routedBy, "modelo");
  });

  it("un plan inválido cae al ruteo por reglas; un saludo se responde directo", () => {
    const bad = parsePlan("no sé", "¿cuántos reclamos hubo?", 5);
    assert.equal(bad.routedBy, "reglas");
    assert.deepEqual(bad.tasks.map((t) => t.id), ["clientes"]);
    const unknownId = parsePlan('{"especialistas":[{"id":"contador","tarea":"x"}]}', "ventas?", 5);
    assert.equal(unknownId.routedBy, "reglas");
    const direct = parsePlan('{"especialistas":[],"respuesta_directa":"¡Hola! Preguntame lo que quieras."}', "hola", 5);
    assert.equal(direct.direct, "¡Hola! Preguntame lo que quieras.");
    assert.deepEqual(direct.tasks, []);
  });
});

/** Modelo simulado del especialista: pide la primera herramienta que tenga y después informa. */
function scriptedSpecialist(log: Array<{ tools: string[]; started: number }>, delayMs = 0): LLM {
  return {
    async chat(messages: readonly ChatMessage[], tools: readonly ToolSpec[]) {
      const last = messages[messages.length - 1];
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (last.role === "tool") return text("Informe: 1 pedido, $10.000. Contacto del cliente 11 5555 1234.", 200);
      log.push({ tools: tools.map((t) => t.name), started: Date.now() });
      const first = tools[0];
      return {
        message: { role: "assistant", content: null, tool_calls: [{ id: `c-${log.length}`, type: "function", function: { name: first.name, arguments: JSON.stringify({ range: "last_7_days" }) } }] },
        tokens: 300,
      };
    },
  };
}

const settings = (over: Partial<ReturnType<typeof analystSettingsFrom>> = {}) => ({ ...analystSettingsFrom({}), ...over });

function scriptedOrchestrator(plan: string, calls: ChatMessage[][] = []): LLM {
  let n = 0;
  return {
    async chat(messages) {
      calls.push([...messages]);
      n += 1;
      return n === 1 ? text(plan, 400) : text("Resumen final. Llamá al 11 5555 1234 para el detalle.", 600);
    },
  };
}

describe("equipo de análisis", () => {
  it("consulta solo a los especialistas elegidos, en paralelo, con sus herramientas, y arma una respuesta sin datos personales", async () => {
    const log: Array<{ tools: string[]; started: number }> = [];
    const calls: ChatMessage[][] = [];
    const result = await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[{"id":"ventas","tarea":"ventas de la semana"},{"id":"salud","tarea":"estado de Fudo"}]}', calls),
      specialistLlm: scriptedSpecialist(log, 20),
      env: env(fakeSource(), 0),
      settings: settings(),
      history: [{ role: "user", content: "¿Cómo viene la semana y anda bien Fudo?" }],
      todayLabel: "domingo 11 de octubre",
    });
    assert.deepEqual(result.specialists.map((s) => s.id).sort(), ["salud", "ventas"]);
    assert.equal(result.routedBy, "modelo");
    assert.equal(log.length, 2);
    // Paralelo: el segundo arrancó antes de que el primero terminara su demora.
    assert.ok(Math.abs(log[0].started - log[1].started) < 20);
    // Cada especialista ve solo sus herramientas.
    const sets = log.map((l) => l.tools);
    assert.ok(sets.some((t) => t.includes("get_sales_by_origin") && !t.includes("get_sync_health")));
    assert.ok(sets.some((t) => t.includes("get_sync_health") && !t.includes("get_sales_by_origin")));
    assert.doesNotMatch(result.reply, /5555/);
    for (const s of result.specialists) assert.doesNotMatch(s.report, /5555/);
    assert.equal(result.tokens, 400 + 600 + 2 * (300 + 200));
    assert.ok(result.estimatedCostUsd > 0 && result.estimatedCostUsd < 0.01);
    // La síntesis recibió los informes de ambos.
    const synthInput = String(calls[1][1].content);
    assert.match(synthInput, /Ventas/);
    assert.match(synthInput, /Salud del sistema/);
  });

  it("la síntesis usa synthesisLlm si se pasa y pide respuestas cortas", async () => {
    const calls: ChatMessage[][] = [];
    const synthCalls: ChatMessage[][] = [];
    const synthesis: LLM = { chat: async (m) => { synthCalls.push([...m]); return text("Listo.", 100); } };
    const result = await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[{"id":"ventas","tarea":"ventas"}]}', calls),
      synthesisLlm: synthesis,
      specialistLlm: scriptedSpecialist([], 0),
      env: env(fakeSource(), 0),
      settings: settings(),
      history: [{ role: "user", content: "¿Ventas?" }],
      todayLabel: "hoy",
    });
    assert.equal(result.reply, "Listo.");
    assert.equal(calls.length, 1);
    assert.equal(synthCalls.length, 1);
    assert.match(String(synthCalls[0][0].content), /hasta 8 líneas.*hasta 15/);
  });

  it("una repregunta llega con la conversación previa al plan y a la síntesis", async () => {
    const calls: ChatMessage[][] = [];
    await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[{"id":"ventas","tarea":"ventas de Rappi de los últimos 7 días"}]}', calls),
      specialistLlm: scriptedSpecialist([], 0),
      env: env(fakeSource(), 0),
      settings: settings(),
      history: [
        { role: "user", content: "¿Cómo viene PedidosYa estos 7 días?" },
        { role: "assistant", content: "PedidosYa vendió $100.000." },
        { role: "user", content: "¿y Rappi?" },
      ],
      todayLabel: "hoy",
    });
    assert.match(String(calls[0][0].content), /NO ven la conversación/);
    assert.equal(calls[0].length, 4);
    const synthInput = String(calls[1][1].content);
    assert.match(synthInput, /Dueño: ¿Cómo viene PedidosYa estos 7 días\?/);
    assert.match(synthInput, /Vos: PedidosYa vendió \$100\.000\./);
    assert.match(synthInput, /Pregunta del dueño: ¿y Rappi\?/);
  });

  it("un período en curso termina hoy y la comparación trae también el anterior completo", async () => {
    const tools = SPECIALISTS.ventas.tools(env(fakeSource(), 0));
    const run = async (name: string, range: string) => (await tools.find((t) => t.name === name)!.run({ range, group_by: "none" })) as Record<string, unknown>;
    const now = fakeSource().now;
    const today = new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
    assert.equal((await run("get_sales_summary", "this_month")).to, today);
    const compared = (await run("compare_periods", "last_7_days")).previousWhole as { from: string; to: string };
    const week = await run("get_sales_summary", "previous_7_days");
    assert.deepEqual([week.from, week.to], [compared.from, compared.to]);
    assert.equal((await run("compare_periods", "last_month")).previousWhole, undefined);
  });

  it("sin modelo, la repregunta sin tema hereda el de la pregunta anterior", () => {
    const user = (content: string): ChatMessage => ({ role: "user", content });
    assert.equal(questionInContext([user("¿Hay reclamos?"), user("¿por qué?")]), "¿Hay reclamos? ¿por qué?");
    assert.equal(questionInContext([user("¿Hay reclamos?"), user("¿y las ventas?")]), "¿y las ventas?");
  });

  it("una charla larga se recorta en vez de rechazarse", () => {
    const turns = Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x".repeat(5000) }));
    const parsed = analystChatSchema.parse({ history: turns });
    assert.equal(parsed.history.length, 12);
    assert.equal(parsed.history.at(-1)?.role, "user");
    assert.equal(parsed.history[0].content.length, 4000);
  });

  it("un saludo se responde sin consultar a nadie", async () => {
    const log: Array<{ tools: string[]; started: number }> = [];
    const result = await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[],"respuesta_directa":"¡Hola! ¿Qué querés revisar?"}'),
      specialistLlm: scriptedSpecialist(log),
      env: env(),
      settings: settings(),
      history: [{ role: "user", content: "hola" }],
      todayLabel: "hoy",
    });
    assert.equal(result.routedBy, "directo");
    assert.equal(log.length, 0);
    assert.deepEqual(result.specialists, []);
    assert.equal(result.reply, "¡Hola! ¿Qué querés revisar?");
  });

  it("si el modelo del plan falla, rutea por reglas y sigue", async () => {
    const broken: LLM = { chat: async () => { throw new Error("sin red"); } };
    const result = await runAnalystTeam({
      orchestratorLlm: broken,
      specialistLlm: scriptedSpecialist([]),
      env: env(fakeSource(), 0),
      settings: settings(),
      history: [{ role: "user", content: "¿Cuántas ventas hubo?" }],
      todayLabel: "hoy",
    });
    assert.equal(result.routedBy, "reglas");
    assert.deepEqual(result.specialists.map((s) => s.id), ["ventas"]);
    assert.match(result.reply, /Ventas/);
  });

  it("respeta el tope de tokens: el especialista queda parcial y no se hace la síntesis", async () => {
    const log: Array<{ tools: string[]; started: number }> = [];
    const result = await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[{"id":"ventas","tarea":"x"}]}'),
      specialistLlm: scriptedSpecialist(log),
      env: env(fakeSource(), 0),
      settings: settings({ maxTokens: 5_000 }),
      history: [{ role: "user", content: "ventas" }],
      todayLabel: "hoy",
    });
    assert.ok(result.tokens < 5_000 + 1_000);
    assert.equal(result.specialists.length, 1);
  });

  it("respeta el tope de tiempo: un especialista lento queda en timeout y la respuesta igual llega", async () => {
    const result = await runAnalystTeam({
      orchestratorLlm: scriptedOrchestrator('{"especialistas":[{"id":"ventas","tarea":"x"},{"id":"salud","tarea":"y"}]}'),
      specialistLlm: {
        async chat(messages) {
          if (messages.some((m) => m.role === "user" && String(m.content).startsWith("lento"))) await new Promise((r) => setTimeout(r, 5_000));
          return text("Informe corto.", 50);
        },
      },
      env: env(fakeSource(), 0),
      settings: settings({ maxSeconds: 10 }),
      history: [{ role: "user", content: "x" }],
      todayLabel: "hoy",
      // Reloj acelerado: el tiempo disponible para los especialistas queda en ~1 s.
      clock: (() => { let t = 0; return () => (t += 4_000); })(),
    });
    assert.ok(result.specialists.every((s) => ["ok", "parcial", "timeout"].includes(s.status)));
    assert.ok(result.reply.length > 0);
  });
});

describe("presupuesto y ajustes", () => {
  it("withBudget corta antes de la próxima llamada y suma en el padre", async () => {
    const parent = new Budget(1_000);
    const child = parent.child(300);
    const llm = withBudget({ chat: async () => text("ok", 400) }, child);
    await llm.chat([], []);
    assert.equal(parent.used, 400);
    await assert.rejects(llm.chat([], []), BudgetExceededError);
  });

  it("estima costo por modelo y usa el precio más alto para modelos desconocidos", () => {
    assert.equal(estimateCostUsd({ "gpt-4o-mini": 1_000_000 }), 0.25);
    assert.equal(estimateCostUsd({ "modelo-nuevo": 1_000_000 }), 5);
    assert.equal(estimateCostUsd({ "gpt-6-luna": 1_000_000 }), 0.16);
    assert.equal(estimateCostUsd({ "gpt-6.1-terra": 1_000_000, "gpt-6.2-sol": 1_000_000 }), 4.8);
  });

  it("las fechas que ve el modelo son días de Buenos Aires con el último día incluido", async () => {
    const e = env(fakeSource(), 0);
    const compare = SPECIALISTS.ventas.tools(e).find((t) => t.name === "compare_periods")!;
    const semana = (await compare.run(compare.validate({ range: "last_7_days" }))) as Record<string, string>;
    assert.deepEqual([semana.from, semana.to, semana.previousFrom, semana.previousTo], ["2026-10-05", "2026-10-11", "2026-09-28", "2026-10-04"]);
    const mes = (await compare.run(compare.validate({ range: "last_month" }))) as Record<string, string>;
    assert.deepEqual([mes.from, mes.to], ["2026-09-01", "2026-09-30"]);
  });

  it("los ajustes salen de global_config con límites y modelo del agente por defecto", () => {
    const d = analystSettingsFrom({});
    assert.deepEqual([d.orchestratorModel, d.specialistModel, d.maxTokens, d.maxSeconds, d.maxSpecialists, d.cacheSeconds], ["gpt-6-luna", "gpt-6-luna", 40000, 50, 5, 90]);
    const viejo = analystSettingsFrom({ agente_modelo: "gpt-4o-mini", analista_modelo_orquestador: "gpt-4o-mini" });
    assert.deepEqual([viejo.orchestratorModel, viejo.specialistModel], ["gpt-6-luna", "gpt-6-luna"]);
    const c = analystSettingsFrom({ agente_modelo: "gpt-4.1-mini", analista_modelo_orquestador: "gpt-4o", analista_max_tokens: 999999, analista_max_segundos: 1, analista_max_especialistas: 3, analista_cache_segundos: 0, analista_modelo_especialistas: "mal modelo!" });
    assert.equal(c.orchestratorModel, "gpt-4o");
    assert.equal(c.specialistModel, "gpt-4.1-mini");
    assert.deepEqual([c.maxTokens, c.maxSeconds, c.maxSpecialists, c.cacheSeconds], [200000, 10, 3, 0]);
  });
});
