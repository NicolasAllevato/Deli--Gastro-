import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import "./helpers/alias.ts";
import { openwaConfigFromEnv, isOpenWAConfigured } from "../src/lib/whatsapp/openwa.ts";
import { chooseManualSender, OPENWA_NOT_CONFIGURED } from "../src/lib/whatsapp/manual-sender.ts";
import { resolveChannel, openwaChannel } from "../workers/whatsapp-bot/src/provider.ts";
import { checkOpenWAWebhook } from "../workers/whatsapp-bot/src/openwa-webhook.ts";
import { handleWebhookEvents, type EntryDeps } from "../workers/whatsapp-bot/src/entry.ts";
import type { InboundRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

const P = await import("../src/lib/auth/permissions.ts");
const metaOf = (staff_role: string, permissions?: Record<string, unknown>) => ({ staff_role, ...(permissions ? { permissions: JSON.stringify(permissions) } : {}) });

const FULL = { OPENWA_URL: "https://wa.x", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "prueba" };

describe("OpenWA: configuración", () => {
  it("exige https", () => {
    assert.equal(openwaConfigFromEnv({ ...FULL, OPENWA_URL: "http://wa.x" }), null);
    assert.equal(openwaConfigFromEnv({ ...FULL, OPENWA_URL: "no-es-url" }), null);
    assert.equal(isOpenWAConfigured(FULL), true);
    assert.equal(isOpenWAConfigured({}), false);
  });
});

describe("PATCH whatsapp_proveedor: solo el dueño", () => {
  it("un gerente o cajero (aun con Configuración general) recibe 403; el dueño pasa", () => {
    const owner = P.staffAccessOf({ staff_role: "admin" });
    const manager = P.staffAccessOf(metaOf("gerente", { "configuracion.general": "all", "comunicacion.conexion": "all" }));
    const cashier = P.staffAccessOf(metaOf("cajero", { "configuracion.general": "all" }));
    assert.equal(P.canWriteConfigKeys(owner, ["whatsapp_proveedor"]), true);
    assert.equal(P.canWriteConfigKeys(manager, ["whatsapp_proveedor"]), false);
    assert.equal(P.canWriteConfigKeys(cashier, ["whatsapp_proveedor"]), false);
    assert.equal(P.isOwnerOnlyPath("/api/whatsapp/provider"), true);
  });
});

describe("Conversaciones: por dónde sale la respuesta manual", () => {
  const openwa = openwaConfigFromEnv(FULL);
  it("meta con cliente: usa Meta; sin cliente: 400", () => {
    assert.deepEqual(chooseManualSender("meta", null, "cliente"), { ok: true, via: "meta", client: "cliente" });
    assert.equal(chooseManualSender("meta", openwa, null).ok, false);
  });
  it("openwa configurado: usa OpenWA", () => {
    const r = chooseManualSender("openwa", openwa, "cliente");
    assert.equal(r.ok && r.via, "openwa");
  });
  it("openwa sin config: 400 y NO cae a Meta aunque Meta esté conectado", () => {
    assert.deepEqual(chooseManualSender("openwa", null, "cliente"), { ok: false, status: 400, error: OPENWA_NOT_CONFIGURED });
  });
});

describe("worker: resolveChannel", () => {
  const meta = async () => ({ wa: "wa", sendText: async () => "meta-id" });
  const noMeta = async () => null;
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);

  it("meta: usa Meta y no mira OpenWA", async () => {
    const c = await resolveChannel({ provider: "meta", openwa: openwaChannel(FULL), meta, log });
    assert.equal(c?.provider, "meta");
    assert.equal(await c?.sendText("1", "x"), "meta-id");
  });
  it("openwa con secrets completos: usa OpenWA, solo texto (sin wa)", async () => {
    const c = await resolveChannel({ provider: "openwa", openwa: openwaChannel(FULL), meta, log });
    assert.equal(c?.provider, "openwa");
    assert.equal(c?.wa, undefined);
  });
  it("openwa sin secrets: cae a Meta y lo registra", async () => {
    logs.length = 0;
    const c = await resolveChannel({ provider: "openwa", openwa: openwaChannel({}), meta, log });
    assert.equal(c?.provider, "meta");
    assert.equal(logs.length, 1);
  });
  it("sin ningún canal: null", async () => {
    assert.equal(await resolveChannel({ provider: "openwa", openwa: null, meta: noMeta, log }), null);
  });
});

describe("worker: webhook de OpenWA, firma y ecos", () => {
  const SECRET = "whsec";
  const NOW = Date.parse("2026-12-05T15:00:00.000Z");
  const sent = JSON.stringify({
    event: "message.sent",
    timestamp: "2026-12-05T15:00:00.000Z",
    sessionId: "prueba",
    data: { id: "OUT1", chatId: "5491155550101@c.us", body: "Ya salgo", type: "text", timestamp: 1786000000 },
  });
  const hex = createHmac("sha256", SECRET).update(sent).digest("hex");

  it("acepta la firma como sha256=<hex> o como hex crudo", () => {
    assert.equal(checkOpenWAWebhook(sent, `sha256=${hex}`, SECRET, NOW).ok, true);
    assert.equal(checkOpenWAWebhook(sent, hex, SECRET, NOW).ok, true);
    assert.equal(checkOpenWAWebhook(sent, "zz", SECRET, NOW).ok, false);
  });

  it("message.sent se convierte en smb_echo y pausa al bot igual que la coexistencia", async () => {
    const checked = checkOpenWAWebhook(sent, hex, SECRET, NOW);
    assert.ok(checked.ok);
    assert.equal(checked.events[0]?.kind, "smb_echo");

    const calls: string[] = [];
    const repo = {
      hasOutbound: async () => false,
      ensureConversation: async (phone: string) => ({ id: `c-${phone}`, phone, humanTakeover: false }),
      saveEcho: async (_id: string, row: { wamid: string }) => (calls.push(`save:${row.wamid}`), true),
      pauseBot: async () => (calls.push("pause"), 1),
      takeoverMinutes: async () => 120,
    } as unknown as InboundRepo;
    const deps: EntryDeps = { repo, phoneNumberId: "prueba", buffer: async () => {}, log: () => {}, now: () => NOW };
    await handleWebhookEvents(checked.events, deps);
    assert.deepEqual(calls, ["save:OUT1", "pause"]);
  });
});
