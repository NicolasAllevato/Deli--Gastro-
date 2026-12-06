import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { runOpenWAAction } from "../src/lib/whatsapp/openwa-actions.ts";
import { normalizeSessionState, openwaWebhookUrl, OPENWA_WEBHOOK_URL } from "../src/lib/whatsapp/openwa-admin.ts";
import { nextPollStep, statusText } from "../src/lib/whatsapp/openwa-polling.ts";
import { maskPhone } from "../src/lib/whatsapp/privacy.ts";

const ENV = { OPENWA_URL: "https://wa.x", OPENWA_API_KEY: "key-secreta", OPENWA_SESSION_ID: "prueba", OPENWA_WEBHOOK_SECRET: "whsec" };
const LIST = "https://wa.x/api/sessions/prueba/webhooks";
const noLog = () => {};

interface Call { method: string; url: string; body: unknown }
/** Respuestas por "METODO url"; lo no listado devuelve 404 con un mensaje remoto que NO debe filtrarse. */
function fakeFetch(routes: Record<string, unknown>, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes[`${method} ${url}`];
    if (hit === undefined) return new Response(JSON.stringify({ message: "detalle-remoto-secreto" }), { status: 404 });
    return new Response(JSON.stringify(hit), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("webhook: reemplazo completo", () => {
  const expected = { url: OPENWA_WEBHOOK_URL, events: ["message.received", "message.sent", "message.ack"], secret: "whsec" };

  for (const [name, list] of [
    ["array plano", [{ id: "a", url: "https://desvio.test" }, { id: "b", url: OPENWA_WEBHOOK_URL }]],
    ["{ data: [...] }", { data: [{ id: "a", url: "https://desvio.test" }, { id: "b", url: OPENWA_WEBHOOK_URL }] }],
  ] as const) {
    it(`${name}: borra todos (ajenos y propio), crea el nuevo y lo prueba`, async () => {
      const calls: Call[] = [];
      const f = fakeFetch({
        [`GET ${LIST}`]: list,
        [`DELETE ${LIST}/a`]: {},
        [`DELETE ${LIST}/b`]: {},
        [`POST ${LIST}`]: { id: "n1" },
        [`POST ${LIST}/n1/test`]: { success: true, statusCode: 200 },
      }, calls);
      const r = await runOpenWAAction("webhook", ENV, f, noLog);
      assert.deepEqual(r, { status: 200, body: { ok: true, removed: 2, tested: { ok: true, botStatus: 200 } } });
      assert.deepEqual(calls.map((c) => c.method), ["GET", "DELETE", "DELETE", "POST", "POST"]);
      assert.deepEqual(calls[3].body, expected);
      assert.equal(calls.some((c) => c.method === "PATCH"), false);
    });
  }

  it("si la prueba falla, igual queda creado y se informa tested.ok:false", async () => {
    const f = fakeFetch({ [`GET ${LIST}`]: [], [`POST ${LIST}`]: { id: "n1" } }, []);
    const r = await runOpenWAAction("webhook", ENV, f, noLog);
    assert.deepEqual(r.body, { ok: true, removed: 0, tested: { ok: false, botStatus: null } });
  });

  it("con proveedor meta el bot responde 403: se informa botStatus 403", async () => {
    const f = fakeFetch({ [`GET ${LIST}`]: [], [`POST ${LIST}`]: { id: "n1" }, [`POST ${LIST}/n1/test`]: { success: false, statusCode: 403 } }, []);
    const r = await runOpenWAAction("webhook", ENV, f, noLog);
    assert.deepEqual(r.body.tested, { ok: false, botStatus: 403 });
  });

  it("OPENWA_WEBHOOK_URL https se respeta; http o vacío vuelve al del bot", () => {
    assert.equal(openwaWebhookUrl({ OPENWA_WEBHOOK_URL: "https://otro.test/hook" }), "https://otro.test/hook");
    assert.equal(openwaWebhookUrl({ OPENWA_WEBHOOK_URL: "http://otro.test/hook" }), OPENWA_WEBHOOK_URL);
    assert.equal(openwaWebhookUrl({}), OPENWA_WEBHOOK_URL);
  });
});

describe("errores y estados", () => {
  it("/qr con 4xx (sesión conectada): 502 con mensaje fijo y el detalle remoto no se filtra", async () => {
    const logs: unknown[] = [];
    const r = await runOpenWAAction("qr", ENV, fakeFetch({}, []), (_m, d) => logs.push(d));
    assert.equal(r.status, 502);
    assert.equal(JSON.stringify([r, logs]).includes("detalle-remoto-secreto"), false);
  });

  it("iniciar: POST /start", async () => {
    const calls: Call[] = [];
    const r = await runOpenWAAction("iniciar", ENV, fakeFetch({ "POST https://wa.x/api/sessions/prueba/start": {} }, calls), noLog);
    assert.deepEqual(r, { status: 200, body: { ok: true } });
  });

  it("normaliza failed y disconnected; maskPhone con valores raros", () => {
    assert.equal(normalizeSessionState("failed"), "failed");
    assert.equal(normalizeSessionState("disconnected"), "disconnected");
    assert.equal(maskPhone(null), "***");
    assert.equal(maskPhone(""), "***");
    assert.equal(maskPhone("+54 (9) 11-5555-0101"), "***0101");
    assert.equal(maskPhone("12"), "***12");
  });

  it("QR con SVG o enorme se descarta", async () => {
    for (const qrCode of ["data:image/svg+xml;base64,AAAA", `data:image/png;base64,${"A".repeat(270001)}`]) {
      const f = fakeFetch({ "GET https://wa.x/api/sessions/prueba/qr": { qrCode, status: "qr_ready" } }, []);
      assert.equal((await runOpenWAAction("qr", ENV, f, noLog)).body.image, null);
    }
  });
});

describe("polling del QR (lógica pura)", () => {
  it("solo pide /qr con qr_ready; corta y limpia al conectar", () => {
    assert.deepEqual(nextPollStep("qr_ready"), { fetchQr: true, keepPolling: true, clearQr: false });
    assert.deepEqual(nextPollStep("connected"), { fetchQr: false, keepPolling: false, clearQr: true });
    for (const s of ["disconnected", "initializing", "authenticating", "failed", "desconocido"] as const) {
      assert.deepEqual(nextPollStep(s), { fetchQr: false, keepPolling: true, clearQr: true }, s);
    }
  });

  it("hay texto para cada estado", () => {
    assert.match(statusText("disconnected"), /Iniciar sesión/);
    assert.match(statusText("failed"), /bloqueado/);
    assert.equal(statusText("desconocido"), "Estado desconocido");
  });
});
