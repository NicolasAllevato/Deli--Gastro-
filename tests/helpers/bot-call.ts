import "./alias.ts";
import { createDemoDb, setConfig, type DemoDb } from "./demo-db.ts";

// Llamada firmada a los endpoints internos del bot, para tests que ejercitan `handleBot` de punta a punta.
const { handleBot } = await import("../../src/lib/bot-internal/handlers.ts");
const { signBotRequest } = await import("../../src/lib/bot-internal/signature.ts");
import type { BotDeps, BotResponse } from "../../src/lib/bot-internal/handlers.ts";
import type { BotOperation } from "../../src/lib/bot-internal/schemas.ts";

const T0 = new Date("2026-10-20T15:00:00.000Z");
const SECRET = "secreto-de-prueba-de-al-menos-32-caracteres";
const CONV = "11111111-1111-4111-8111-111111111111";
const NEAR = { label: "1234, Avenida Corrientes, San Nicolás, CABA", lat: -34.6037, lng: -58.3816 };
const fakeGateway = { createCheckout: async () => ({ id: "pref-1", url: "https://pago.test/abc" }) } as never;
const iso = (offsetSeconds: number) => new Date(T0.getTime() + offsetSeconds * 1000).toISOString();

function newDemo(): DemoDb {
  return createDemoDb((s) => {
    setConfig(s, "horario_apertura", "00:00");
    setConfig(s, "horario_cierre", "23:59");
    setConfig(s, "bot_orders_enabled", true);
    s.wa_conversations.push({
      id: CONV, client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {},
      human_takeover: false, last_inbound_at: null, updated_at: T0.toISOString(), created_at: T0.toISOString(),
    });
    const msg = (wamid: string, direction: string, at: number) =>
      s.wa_messages.push({ id: crypto.randomUUID(), conversation_id: CONV, wamid, direction, type: "text", body: "x", status: null, tokens: null, created_at: iso(at) });
    msg("w1", "in", -120);
    msg("w2", "in", -60);
    msg("w3", "in", -30);
    msg("out1", "out", -50);
  });
}

async function call(demo: DemoDb, op: BotOperation, body: Record<string, unknown>, extraDeps: Partial<BotDeps> = {}): Promise<BotResponse> {
  const path = `/api/internal/bot/${op}`;
  const rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(T0.getTime() / 1000));
  const nonce = crypto.randomUUID();
  const signature = signBotRequest(SECRET, { timestamp, nonce, method: "POST", path, body: rawBody });
  const headers = new Map<string, string>([["x-bot-timestamp", timestamp], ["x-bot-signature", signature], ["x-bot-nonce", nonce], ["idempotency-key", String(body.inboundWamid)]]);
  return handleBot(
    op,
    { method: "POST", path, headers: { get: (n) => headers.get(n.toLowerCase()) ?? null }, rawBody, ip: "1.2.3.4" },
    {
      db: demo.db,
      secrets: { current: SECRET, previous: "" },
      now: () => T0,
      rateLimit: async () => true,
      geocode: async () => [NEAR],
      gateway: () => fakeGateway,
      log: () => undefined,
      ...extraDeps,
    },
  );
}

const quoteBody = (demo: DemoDb, extra: Record<string, unknown> = {}) => ({
  conversationId: CONV,
  inboundWamid: "w1",
  items: [{ product_id: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
  address: "Av. Corrientes 1234",
  ...extra,
});
const confirmBody = (extra: Record<string, unknown> = {}) => ({ conversationId: CONV, inboundWamid: "w2", payment_method: "Mercado Pago", ...extra });
const draftOf = (demo: DemoDb) => (demo.store.wa_conversations[0]!.state as { draft?: unknown }).draft;

export const callBot = { newDemo, call, quoteBody, confirmBody, draftOf };
