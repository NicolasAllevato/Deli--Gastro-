import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { runOpenWAAction } from "../src/lib/whatsapp/openwa-actions.ts";
import { normalizeSessionState, OPENWA_WEBHOOK_URL } from "../src/lib/whatsapp/openwa-admin.ts";

const P = await import("../src/lib/auth/permissions.ts");
const metaOf = (staff_role: string, permissions?: Record<string, unknown>) => ({ staff_role, ...(permissions ? { permissions: JSON.stringify(permissions) } : {}) });

const ENV = { OPENWA_URL: "https://wa.x", OPENWA_API_KEY: "key-secreta", OPENWA_SESSION_ID: "prueba", OPENWA_WEBHOOK_SECRET: "whsec" };
const PNG = "data:image/png;base64,iVBORw0KGgo=";

interface Call { url: string; method: string; body: unknown; apiKey: string | undefined }
function fakeFetch(routes: Record<string, unknown>, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined, apiKey: (init.headers as Record<string, string>)["X-API-Key"] });
    const hit = routes[`${method} ${url}`];
    if (hit === undefined) return new Response(JSON.stringify({ message: "no existe" }), { status: 404 });
    return new Response(JSON.stringify(hit), { status: 200 });
  }) as unknown as typeof fetch;
}
const noLog = () => {};

describe("permisos de /api/whatsapp/openwa/*", () => {
  it("solo el dueño: gerente y cajero reciben denegado, aunque tengan permiso de Conexión", () => {
    const owner = P.staffAccessOf({ staff_role: "admin" });
    const manager = P.staffAccessOf(metaOf("gerente", { "comunicacion.conexion": "all", "configuracion.general": "all" }));
    for (const path of ["/api/whatsapp/openwa/estado", "/api/whatsapp/openwa/qr", "/api/whatsapp/openwa/webhook"]) {
      assert.equal(P.isOwnerOnlyPath(path), true, path);
      assert.equal(P.evaluateAccess(owner, path, "POST").allowed, true, path);
      assert.equal(P.evaluateAccess(manager, path, "GET").allowed, false, path);
    }
  });
});

describe("estado de la sesión", () => {
  it("normaliza: ready = connected y lo desconocido = desconocido", () => {
    assert.equal(normalizeSessionState("qr_ready"), "qr_ready");
    assert.equal(normalizeSessionState("ready"), "connected");
    assert.equal(normalizeSessionState("connected"), "connected");
    assert.equal(normalizeSessionState("algo-nuevo"), "desconocido");
    assert.equal(normalizeSessionState(undefined), "desconocido");
  });

  it("devuelve estado y número enmascarado, con X-API-Key hacia OpenWA", async () => {
    const calls: Call[] = [];
    const f = fakeFetch({ "GET https://wa.x/api/sessions/prueba": { id: "prueba", status: "connected", phone: "5491155550101", pushName: "Prueba" } }, calls);
    const r = await runOpenWAAction("estado", ENV, f, noLog);
    assert.deepEqual(r, { status: 200, body: { status: "connected", phone: "***0101", pushName: "Prueba" } });
    assert.equal(calls[0].apiKey, "key-secreta");
  });
});

describe("proxy del QR", () => {
  it("pasa la imagen si es un data URL de imagen", async () => {
    const f = fakeFetch({ "GET https://wa.x/api/sessions/prueba/qr": { qrCode: PNG, status: "qr_ready" } }, []);
    assert.deepEqual((await runOpenWAAction("qr", ENV, f, noLog)).body, { status: "qr_ready", image: PNG });
  });

  it("descarta lo que no sea imagen base64 (texto, javascript:, URLs)", async () => {
    for (const qrCode of ["2@abc,def==", "javascript:alert(1)", "data:text/html;base64,AAAA", "https://evil.test/x.png"]) {
      const f = fakeFetch({ "GET https://wa.x/api/sessions/prueba/qr": { qrCode, status: "qr_ready" } }, []);
      assert.equal((await runOpenWAAction("qr", ENV, f, noLog)).body.image, null, qrCode);
    }
  });

  it("falla de OpenWA: 502 con mensaje fijo, sin filtrar el detalle ni la API key", async () => {
    const logs: unknown[] = [];
    const f = fakeFetch({}, []);
    const r = await runOpenWAAction("qr", ENV, f, (_m, d) => logs.push(d));
    assert.equal(r.status, 502);
    assert.deepEqual(r.body, { error: "No se pudo obtener el QR de OpenWA." });
    assert.equal(JSON.stringify(r).includes("key-secreta"), false);
    assert.equal(logs.length, 1);
  });

  it("sin configuración (o con http): 400", async () => {
    assert.equal((await runOpenWAAction("qr", {}, fakeFetch({}, []), noLog)).status, 400);
    assert.equal((await runOpenWAAction("qr", { ...ENV, OPENWA_URL: "http://wa.x" }, fakeFetch({}, []), noLog)).status, 400);
  });
});

describe("webhook de la sesión (upsert)", () => {
  const list = "https://wa.x/api/sessions/prueba/webhooks";
  const expectedBody = { url: OPENWA_WEBHOOK_URL, events: ["message.received", "message.sent", "message.ack"], secret: "whsec", active: true };

  it("sin webhook propio: lo crea con los eventos y el secreto", async () => {
    const calls: Call[] = [];
    const f = fakeFetch({ [`GET ${list}`]: [{ id: "w0", url: "https://otro.test" }], [`POST ${list}`]: { id: "w1" } }, calls);
    const r = await runOpenWAAction("webhook", ENV, f, noLog);
    assert.deepEqual(r, { status: 200, body: { ok: true, action: "created" } });
    assert.deepEqual(calls.at(-1)?.body, expectedBody);
  });

  it("con webhook propio: lo actualiza por PATCH (supuesto) en vez de duplicarlo", async () => {
    const calls: Call[] = [];
    const f = fakeFetch({ [`GET ${list}`]: [{ id: "w9", url: OPENWA_WEBHOOK_URL }], "PATCH https://wa.x/api/webhooks/w9": { id: "w9" } }, calls);
    const r = await runOpenWAAction("webhook", ENV, f, noLog);
    assert.deepEqual(r.body, { ok: true, action: "updated" });
    assert.equal(calls.at(-1)?.method, "PATCH");
    assert.deepEqual(calls.at(-1)?.body, expectedBody);
  });

  it("sin OPENWA_WEBHOOK_SECRET: 400 y no llama a OpenWA", async () => {
    const calls: Call[] = [];
    const { OPENWA_WEBHOOK_SECRET: _omit, ...env } = ENV;
    void _omit;
    const r = await runOpenWAAction("webhook", env, fakeFetch({}, calls), noLog);
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });
});
