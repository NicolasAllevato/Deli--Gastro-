import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { runAgent } from "@/lib/agent/loop";
import { createOpenAI, razona } from "@/lib/agent/openai";
import { loadOpenAIKey } from "@/lib/agent/settings";
import { readConfig } from "@/lib/orders-server";
import { TtlCache } from "@/lib/analyst/cache";
import { USAGE_KEY, addUsage, checkDailyCap, type UsageStore } from "@/lib/analyst/dailyCap";
import { isAuthorizationError, requireRole } from "@/lib/auth/requireRole";
import { rateLimit } from "@/utils/rate-limit";
import { runAnalystTeam } from "@/lib/analyst/orchestrator";
import { createServerSource } from "@/lib/analyst/serverSource";
import { analystSettingsFrom } from "@/lib/analyst/settings";
import type { ChatMessage } from "@/lib/agent/types";
import {
  buildIndicators, deliveryTimes, newVsReturning, recurringCustomers, reviewsSummary, salesSummary, productSales,
} from "@/lib/reports/analytics";
import { loadReportData } from "@/lib/reports/data";
import { createDemoReportsLlm } from "@/lib/reports/demoLlm";
import { RANGE_KEYS, RANGE_LABELS, elapsedDays, previousBounds, rangeBounds, type RangeKey } from "@/lib/reports/range";
import { buildReportTools, buildReportsPrompt } from "@/lib/reports/tools";
import { formatDateAR } from "@/lib/time-ar";

const rangeSchema = z.enum(RANGE_KEYS as [RangeKey, ...RangeKey[]]);
const TOP = 5;

const chatSchema = z.object({
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(30),
});

const QUESTIONS_PER_MINUTE = 5;

function usageStore(db: ReturnType<typeof createAdminClient>): UsageStore {
  return {
    read: async () => (await readConfig(db))[USAGE_KEY],
    write: async (value) => {
      const { error } = await db.from("global_config").upsert([{ key: USAGE_KEY, value: { day: value.day, usd: value.usd } }], { onConflict: "key" });
      if (error) throw new Error(error.message);
    },
  };
}

const ORCHESTRATOR_REPLY_TOKENS = 900;
const SPECIALIST_REPLY_TOKENS = 600;
const FALLBACK = "No pude armar el informe. Probá de nuevo o reformulá la pregunta.";

async function resolveLlms(db: ReturnType<typeof createAdminClient>) {
  const settings = analystSettingsFrom(await readConfig(db));
  const apiKey = await loadOpenAIKey(db);
  if (apiKey) {
    return {
      demo: false,
      settings,
      orchestrator: createOpenAI({ apiKey, model: settings.orchestratorModel, maxReplyTokens: ORCHESTRATOR_REPLY_TOKENS, reasoningEffort: "none" }),
      specialist: createOpenAI({ apiKey, model: settings.specialistModel, maxReplyTokens: SPECIALIST_REPLY_TOKENS, reasoningEffort: "none" }),
      synthesis: createOpenAI({
        apiKey,
        model: settings.orchestratorModel,
        maxReplyTokens: razona(settings.orchestratorModel) ? ORCHESTRATOR_REPLY_TOKENS * 3 : ORCHESTRATOR_REPLY_TOKENS,
        reasoningEffort: "low",
      }),
    };
  }
  if (!isDemoMode()) return null;
  const demo = createDemoReportsLlm();
  return { demo: true, settings, orchestrator: demo, specialist: demo, synthesis: demo };
}

// Un caché por instancia del Worker: la misma consulta repetida en unos segundos no vuelve a leer la base.
const toolCache = new TtlCache();

/** Resumen del período para el tablero de informes (sin IA: no gasta tokens). */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;

  const range = rangeSchema.safeParse(req.nextUrl.searchParams.get("range") ?? "last_7_days");
  if (!range.success) return NextResponse.json({ error: "Período inválido." }, { status: 400 });

  const data = await loadReportData(createAdminClient());
  const bounds = rangeBounds(range.data);
  const now = new Date();
  const indicators = buildIndicators(data.orders, bounds, previousBounds(range.data, now), elapsedDays(bounds, now));

  return NextResponse.json({
    indicators,
    range: range.data,
    label: RANGE_LABELS[range.data],
    sales: salesSummary(data.orders, bounds, "day"),
    channels: salesSummary(data.orders, bounds, "channel").groups,
    // Dos tablas: combos (con su monto) y productos (sueltos + lo que vino dentro de combos, esto último a $0).
    ...(({ combos, products }) => ({ topCombos: combos, topProducts: products }))(productSales(data.orders, bounds, data.priceByName, TOP, data.comboRules)),
    recurring: recurringCustomers(data.orders, bounds, data.clients, 2).slice(0, TOP),
    customers: newVsReturning([...data.orders, ...data.history], bounds),
    truncated: data.truncated,
    historyTruncated: data.historyTruncated,
    times: deliveryTimes(data.orders, bounds),
    reviews: reviewsSummary(data.reviews, bounds),
  });
}

/** Pregunta en lenguaje natural: un orquestador reparte la consulta entre especialistas de solo lectura. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 20);
  if (denied) return denied;

  // Límite propio por usuario: cada pregunta mueve varios modelos, así que es más estricto que el general.
  const auth = await requireRole("admin", req);
  const userKey = isAuthorizationError(auth) ? "anon" : auth.user.id;
  if (!(await rateLimit(`analista:${userKey}`, QUESTIONS_PER_MINUTE, 60_000))) {
    return NextResponse.json({ error: "Hiciste muchas preguntas seguidas. Esperá un minuto y volvé a probar." }, { status: 429 });
  }

  const parsed = chatSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || parsed.data.history.at(-1)?.role !== "user") {
    return NextResponse.json({ error: "Escribí tu pregunta." }, { status: 400 });
  }

  const db = createAdminClient();
  const llms = await resolveLlms(db);
  if (!llms) return NextResponse.json({ error: "Cargá la clave de OpenAI en Agente IA para usar el analista." }, { status: 400 });

  const usage = usageStore(db);
  if (!llms.demo) {
    const cap = await checkDailyCap(usage, llms.settings.dailyCapUsd, new Date());
    if (!cap.allowed) {
      return NextResponse.json(
        { error: `El analista llegó al tope de gasto diario (US$${llms.settings.dailyCapUsd}). Vuelve a estar disponible mañana, o el dueño puede subir el tope en la configuración.` },
        { status: 429 },
      );
    }
  }

  try {
    const now = new Date();
    const todayLabel = formatDateAR(now, { dateStyle: "full" });
    const history = parsed.data.history as ChatMessage[];

    if (llms.demo) {
      // Demo sin clave: el modelo simulado solo sabe elegir una herramienta por palabra clave.
      const result = await runAgent({
        llm: llms.orchestrator, system: buildReportsPrompt(todayLabel), history,
        tools: buildReportTools(await loadReportData(db)), fallbackReply: FALLBACK,
      });
      return NextResponse.json({ reply: result.reply, tokens: result.tokens, specialists: [] });
    }

    const team = await runAnalystTeam({
      orchestratorLlm: llms.orchestrator,
      synthesisLlm: llms.synthesis,
      specialistLlm: llms.specialist,
      env: { source: createServerSource(now), cache: toolCache, cacheMs: llms.settings.cacheSeconds * 1000 },
      settings: llms.settings,
      history,
      todayLabel,
    });
    await addUsage(usage, team.estimatedCostUsd, now).catch((e: unknown) => console.error("[analista] no se pudo registrar el gasto", e instanceof Error ? e.message : e));
    console.info(JSON.stringify({
      evt: "analista_uso", tokens: team.tokens, estimatedCostUsd: team.estimatedCostUsd, ms: team.ms, routedBy: team.routedBy,
      specialists: team.specialists.map((s) => ({ id: s.id, status: s.status, ms: s.ms, tokens: s.tokens })),
      models: { orchestrator: llms.settings.orchestratorModel, specialists: llms.settings.specialistModel },
    }));
    return NextResponse.json({
      reply: team.reply || FALLBACK,
      tokens: team.tokens,
      estimatedCostUsd: team.estimatedCostUsd,
      routedBy: team.routedBy,
      specialists: team.specialists.map(({ id, label, status, ms, tokens }) => ({ id, label, status, ms, tokens })),
    });
  } catch (error: unknown) {
    console.error("[analista] falló la consulta", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "El analista no pudo responder. Revisá la clave de OpenAI." }, { status: 502 });
  }
}
