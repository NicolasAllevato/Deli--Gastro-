/** Tip de registro del bot: solo tras confirmar un pedido, sin cuenta, una vez cada 30 días y sin afectar al pedido. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { renderQuoteSummary, renderFinalSummary } from "../workers/whatsapp-bot/src/orders/flow.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { SIGNUP_TIP_MARKER } from "../workers/whatsapp-bot/src/bot/signup-tip.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, HistoryItem } from "../workers/whatsapp-bot/src/repo/types.ts";
import { verifyWaSignupToken } from "../src/lib/clients/wa-signup-token.ts";

const PHONE = "5491100000009";
const PID = "11111111-1111-4111-8111-111111111111";
const SECRET = "t".repeat(40);
const FIRST = renderQuoteSummary(
  { lines: [{ name: "Muzzarella grande", qty: 1, price: 18000 }], subtotal: 18000, delivery_fee: 1500, total: 19500, resolved_address: "5000, Avenida Rivadavia, Caballito", points: 90 },
  "Av Rivadavia 5000 piso 3 dto B",
)!;
const CASH_FINAL = renderFinalSummary(FIRST, "Efectivo")!;

function world(opts: { clientId?: string | null; secret?: string; confirmOk?: boolean; failTip?: boolean; tipBefore?: boolean } = {}) {
  const log: HistoryItem[] = [{ direction: "out", body: CASH_FINAL }];
  const sent: string[] = [];
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: opts.clientId ?? null, displayName: "Ana", humanTakeover: false }),
    history: async (_c, limit) => log.slice(-limit),
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_orders_enabled: true }),
    menu: async () => [{ id: PID, name: "Muzzarella grande", description: null, price: 18000, category: "Pizzas" }],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); log.push({ direction: "out", body }); },
    saveTranscript: async () => {},
    signupTipSentSince: async () => opts.tipBefore === true || log.some((m) => m.direction === "out" && m.body.startsWith(SIGNUP_TIP_MARKER)),
  };
  const orders: OrdersClient = {
    quote: async () => ok({}),
    confirm: async () => (opts.confirmOk === false ? { ok: false, status: 500, kind: "server", code: "x", error: "x" } as unknown as OrderResponse : ok({ order_code: "A-12", total: 19500 })),
    cancel: async () => ok({}),
    status: async () => ok({ found: false }),
  };
  const run: TurnDeps["run"] = async (_m, input) =>
    "response_format" in input ? { response: JSON.stringify({ intent: "pedido_confirmar", confidence: 0.95 }) } : { response: "Dale" };
  let n = 0;
  const deps: TurnDeps = {
    repo, run, transcribe: async () => null, appUrl: "https://dely.opsyn.app", portalUrl: "https://pedidos.la-gambeta.com", orders, log: () => {},
    send: async (_p, text) => {
      if (opts.failTip && text.startsWith(SIGNUP_TIP_MARKER)) throw new Error("meta caído");
      return `o-${++n}`;
    },
    ...(opts.secret === undefined ? { signupLinkSecret: SECRET } : opts.secret ? { signupLinkSecret: opts.secret } : {}),
  };
  let w = 0;
  const say = (text: string) => {
    log.push({ direction: "in", body: text });
    return processTurn({ phone: PHONE, text, wamids: [`w${++w}`], audios: [], receivedAt: 0 }, deps);
  };
  return { say, sent };
}

const tips = (sent: string[]) => sent.filter((t) => t.startsWith(SIGNUP_TIP_MARKER));

describe("tip de registro del bot", () => {
  it("tras confirmar un pedido sin cuenta manda, aparte, el link firmado con el teléfono del chat", async () => {
    const w = world();
    await w.say("sí");
    assert.match(w.sent.at(-2)!, /^¡Listo! Tu pedido quedó confirmado/);
    assert.equal(tips(w.sent).length, 1);
    const url = /https:\/\/pedidos\.la-gambeta\.com\/registro\?wa=([\w.-]+)/.exec(w.sent.at(-1)!);
    assert.ok(url, "el link usa la URL del portal");
    assert.equal(await verifyWaSignupToken(SECRET, url[1]), `+${PHONE}`);
  });

  it("una sola vez cada 30 días: el segundo pedido no repite el tip", async () => {
    const w = world();
    await w.say("sí");
    w.sent.length = 0;
    await w.say("sí");
    assert.equal(tips(w.sent).length, 0);
    const again = world({ tipBefore: true });
    await again.say("sí");
    assert.equal(tips(again.sent).length, 0);
  });

  it("no se manda con cuenta vinculada, sin secreto ni si el pedido no se confirmó", async () => {
    for (const opts of [{ clientId: "cl1" }, { secret: "" }, { confirmOk: false }]) {
      const w = world(opts);
      await w.say("sí");
      assert.equal(tips(w.sent).length, 0, JSON.stringify(opts));
    }
  });

  it("si falla el envío del tip, el pedido igual queda confirmado y el turno no falla", async () => {
    const w = world({ failTip: true });
    await w.say("sí");
    assert.match(w.sent.at(-1)!, /^¡Listo! Tu pedido quedó confirmado/);
    assert.equal(tips(w.sent).length, 0);
  });
});
