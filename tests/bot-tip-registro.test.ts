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

function world(opts: { clientId?: string | null; accountLinked?: boolean; mp?: boolean; site?: boolean; secret?: string; confirmOk?: boolean; failTip?: boolean; tipBefore?: boolean } = {}) {
  const log: HistoryItem[] = [
    ...(opts.site ? [{ direction: "in" as const, body: "Pedido web #57\n¡Hola La Gambeta! Quisiera pedir:\n\n• 1 x Muzzarella grande — $18.000\n\nTotal estimado: $19.500\n\nEntrega: Delivery\nDirección: Av Rivadavia 5000\nPago: Efectivo\nNombre: Ana" }] : []),
    { direction: "out", body: opts.mp ? renderFinalSummary(FIRST, "Mercado Pago")! : CASH_FINAL },
  ];
  let clientId: string | null = opts.clientId ?? null;
  const sent: string[] = [];
  /** Lo que sale por WhatsApp (con el link completo); `sent` es lo que queda guardado en el historial. */
  const wire: string[] = [];
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId, displayName: "Ana", accountLinked: opts.accountLinked === true, humanTakeover: false }),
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
    confirm: async () => {
      if (opts.confirmOk === false) return { ok: false, status: 500, kind: "server", code: "x", error: "x" } as unknown as OrderResponse;
      clientId = "cl-nuevo";
      return opts.mp ? ok({ awaiting_payment: true, payment_url: "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1", total: 19500 }) : ok({ order_code: "A-12", total: 19500 });
    },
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
      wire.push(text);
      return `o-${++n}`;
    },
    ...(opts.secret === undefined ? { signupLinkSecret: SECRET } : opts.secret ? { signupLinkSecret: opts.secret } : {}),
  };
  let w = 0;
  const say = (text: string) => {
    log.push({ direction: "in", body: text });
    return processTurn({ phone: PHONE, text, wamids: [`w${++w}`], audios: [], receivedAt: 0 }, deps);
  };
  return { say, sent, wire };
}

const tips = (sent: string[]) => sent.filter((t) => t.startsWith(SIGNUP_TIP_MARKER));

describe("tip de registro del bot", () => {
  it("tras confirmar un pedido sin cuenta manda, aparte, el link firmado con el teléfono del chat", async () => {
    const w = world();
    await w.say("sí");
    assert.match(w.sent.at(-2)!, /^¡Listo! Tu pedido quedó confirmado/);
    assert.equal(tips(w.sent).length, 1);
    const url = /https:\/\/pedidos\.la-gambeta\.com\/registro\?wa=([\w.-]+)/.exec(w.wire.at(-1)!);
    assert.ok(url, "el link usa la URL del portal");
    assert.equal(await verifyWaSignupToken(SECRET, url[1]), `+${PHONE}`);
  });

  it("el historial guarda el link con el token tapado y el tope de 30 días sigue funcionando", async () => {
    const w = world();
    await w.say("sí");
    const saved = w.sent.filter((b) => b.startsWith(SIGNUP_TIP_MARKER));
    assert.equal(saved.length, 1);
    assert.match(saved[0]!, /registro\?wa=…/);
    assert.ok(!/wa=[\w-]{10,}/.test(saved[0]!), "ni un pedazo del token queda guardado");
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

  it("una ficha de pedidos sin cuenta vinculada también recibe el tip, con el aviso para vincular y el perfil", async () => {
    const w = world({ clientId: "ficha-vieja" });
    await w.say("sí");
    const tip = tips(w.sent)[0];
    assert.ok(tip);
    assert.match(tip, /https:\/\/pedidos\.la-gambeta\.com\/cliente\/perfil/);
    assert.match(tip, /mandámelo por acá/);
    assert.match(tip, /vence en 24 horas/);
    assert.ok(tip.split("\n").length <= 5);
    assert.doesNotMatch(tip, /no tenés cuenta|ya existe|encontramos/i);
  });

  it("sale también con un pedido del sitio y con Mercado Pago", async () => {
    for (const opts of [{ site: true }, { mp: true }, { site: true, mp: true }]) {
      const w = world(opts);
      await w.say("sí");
      assert.equal(tips(w.sent).length, 1, JSON.stringify(opts));
    }
  });

  it("el estado real tras confirmar (ya hay ficha, no cuenta) no repite el tip dentro de los 30 días", async () => {
    const w = world();
    await w.say("sí");
    w.sent.length = 0;
    await w.say("sí");
    assert.equal(tips(w.sent).length, 0);
  });

  it("no se manda con cuenta vinculada, sin secreto ni si el pedido no se confirmó", async () => {
    for (const opts of [{ clientId: "cl1", accountLinked: true }, { secret: "" }, { confirmOk: false }]) {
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
