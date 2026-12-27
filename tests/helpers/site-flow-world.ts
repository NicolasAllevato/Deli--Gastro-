/** Mundo mínimo para probar `runSiteTurn` con un cliente de pedidos falso. */
import { newOrderState, type OrderTurn } from "../../workers/whatsapp-bot/src/orders/flow.ts";
import type { OrderFailure, OrdersClient, QuoteRequest } from "../../workers/whatsapp-bot/src/orders/client.ts";
import { runSiteTurn, type SiteFlowEnv } from "../../workers/whatsapp-bot/src/orders/site-flow.ts";
import type { HistoryItem, ZoneInfo } from "../../workers/whatsapp-bot/src/repo/types.ts";
import { fixtureCatalog, fixtureGroups, fixtureLinks, fixtureMenu } from "./site-fixture.ts";

export type QuoteAnswer = { ok: true; status: number; data: Record<string, unknown> } | OrderFailure;

export function world(opts: { quotes?: QuoteAnswer[]; zones?: ZoneInfo[]; config?: Record<string, unknown>; catalog?: boolean } = {}) {
  const quotes: QuoteRequest[] = [];
  const state = { takeover: 0 };
  const answers = [...(opts.quotes ?? [])];
  const menu = fixtureMenu();
  const client = {
    status: async () => ({ ok: true, status: 200, data: { ok: true, found: false } }),
    quote: async (body: QuoteRequest): Promise<QuoteAnswer> => {
      quotes.push(body);
      const next = answers.length > 0 ? answers.shift()! : undefined;
      if (next) return next;
      const lines = body.items.map((i) => ({ name: menu.find((m) => m.id === i.product_id)?.name ?? "?", qty: i.qty, price: menu.find((m) => m.id === i.product_id)?.price ?? 0 }));
      const subtotal = lines.reduce((n, l) => n + l.qty * l.price, 0);
      return { ok: true, status: 200, data: { ok: true, lines, subtotal, delivery_fee: 0, total: subtotal, resolved_address: body.address ?? "x", payment_methods: ["Efectivo", "Mercado Pago"] } };
    },
  } as unknown as OrdersClient;
  const run = (text: string, history: HistoryItem[], env: Partial<SiteFlowEnv> = {}) => {
    const t: OrderTurn = {
      client,
      repo: {
        menu: async () => menu, optionGroups: async () => fixtureGroups(), siteLinks: async () => fixtureLinks(),
        zones: async () => opts.zones ?? [], config: async () => opts.config ?? {},
        setTakeover: async () => { state.takeover++; },
      } as unknown as OrderTurn["repo"],
      conversation: { id: "c1", phone: "5491100000001", clientId: null, displayName: null, humanTakeover: false },
      inboundWamid: "w9", inboundText: text, hasAudio: false, lastBotMessage: null, appUrl: "https://x.test", hours: { open: "00:00", close: "23:59" }, state: newOrderState(),
    };
    return runSiteTurn(t, { catalog: async () => (opts.catalog === false ? null : fixtureCatalog()), maxUnits: 12, humanReply: "HUMANO", ...env }, text, history).then((result) => ({ result, t }));
  };
  return { quotes, state, run };
}

