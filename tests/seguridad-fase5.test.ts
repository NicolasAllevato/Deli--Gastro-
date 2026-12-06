/**
 * Seguridad fase 5: modo demo cerrado en producción, IP del cliente por cf-connecting-ip
 * y anti-replay del Worker pedidos-webhook.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import "./helpers/alias.ts";
import { createTestDb, seed } from "./helpers/sqlite-d1.ts";

const { demoModeFor } = await import("../src/lib/demo/mode.ts");
const { getClientIp } = await import("../src/utils/rate-limit.ts");
const { pinKeyB64 } = await import("../src/lib/courier-pin-crypto.ts");
const { handleOrderWebhook } = await import("../workers/pedidos-webhook/src/handler.ts");

describe("modo demo", () => {
  it("sin NEXT_PUBLIC_DEMO_MODE nunca se activa", () => {
    assert.equal(demoModeFor({}), false);
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_ALLOWED: "1" }), false);
  });
  it("en desarrollo/test alcanza con NEXT_PUBLIC_DEMO_MODE", () => {
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true", NODE_ENV: "development" }), true);
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true" }), true);
  });
  it("en un build de producción exige NEXT_PUBLIC_DEMO_ALLOWED=1", () => {
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true", NODE_ENV: "production" }), false);
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true", NODE_ENV: "production", NEXT_PUBLIC_DEMO_ALLOWED: "0" }), false);
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true", NODE_ENV: "production", NEXT_PUBLIC_DEMO_ALLOWED: "1" }), true);
  });
  it("nunca en producción de Vercel", () => {
    assert.equal(demoModeFor({ NEXT_PUBLIC_DEMO_MODE: "true", VERCEL_ENV: "production", NEXT_PUBLIC_DEMO_ALLOWED: "1" }), false);
  });
  it("la clave fija de PIN del demo no se usa en producción sin autorización", () => {
    const prod = { NEXT_PUBLIC_DEMO_MODE: "true", NODE_ENV: "production" } as unknown as NodeJS.ProcessEnv;
    assert.equal(pinKeyB64(prod), null);
  });
});

describe("getClientIp", () => {
  const req = (headers: Record<string, string>) => new Request("https://x/", { headers });
  it("prefiere cf-connecting-ip sobre x-forwarded-for", () => {
    assert.equal(getClientIp(req({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9, 8.8.8.8" })), "1.2.3.4");
  });
  it("sin cf-connecting-ip usa el último x-forwarded-for, luego x-real-ip", () => {
    assert.equal(getClientIp(req({ "x-forwarded-for": "9.9.9.9, 8.8.8.8" })), "8.8.8.8");
    assert.equal(getClientIp(req({ "x-real-ip": "7.7.7.7" })), "7.7.7.7");
    assert.equal(getClientIp(req({})), "unknown");
  });
  it("en Workers sin cf-connecting-ip no lee x-forwarded-for ni x-real-ip", () => {
    assert.equal(getClientIp(req({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "7.7.7.7" }), true), "unknown");
    assert.equal(getClientIp(req({ "cf-connecting-ip": "1.2.3.4" }), true), "1.2.3.4");
  });
});

describe("pedidos-webhook anti-replay", () => {
  const SECRET = "s".repeat(40);
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => { db = createTestDb(); seed(db); });

  const body = JSON.stringify({ items_desc: "Pizza", total: 10 });
  const sig = (ts: string, nonce: string, b = body) => createHmac("sha256", SECRET).update(`${ts}.${nonce}.${b}`).digest("hex");
  const nowS = () => String(Math.floor(Date.now() / 1000));
  const send = (headers: Record<string, string>, env: Record<string, unknown> = {}) =>
    handleOrderWebhook(new Request("https://x/", { method: "POST", body, headers }), { DB: db, WEBHOOK_SECRET: SECRET, ...env });
  const signed = (ts: string, nonce: string) => ({
    "x-webhook-timestamp": ts, "x-webhook-nonce": nonce, "x-webhook-signature": sig(ts, nonce),
  });

  it("acepta un evento firmado con timestamp y nonce, y rechaza el reenvío (409)", async () => {
    const ts = nowS();
    assert.equal((await send(signed(ts, "nonce-0000000000001"))).status, 201);
    assert.equal((await send(signed(ts, "nonce-0000000000001"))).status, 409);
  });
  it("rechaza timestamp fuera de ±5 min", async () => {
    const old = String(Math.floor(Date.now() / 1000) - 6 * 60);
    assert.equal((await send(signed(old, "nonce-0000000000002"))).status, 401);
    const future = String(Math.floor(Date.now() / 1000) + 6 * 60);
    assert.equal((await send(signed(future, "nonce-0000000000003"))).status, 401);
  });
  it("el timestamp está firmado: cambiarlo invalida la firma", async () => {
    const ts = nowS();
    const h = signed(ts, "nonce-0000000000004");
    assert.equal((await send({ ...h, "x-webhook-timestamp": String(Number(ts) + 1) })).status, 401);
  });
  it("la firma vieja (solo body) se rechaza por defecto", async () => {
    const legacy = createHmac("sha256", SECRET).update(body).digest("hex");
    assert.equal((await send({ "x-webhook-signature": legacy })).status, 401);
  });
  it("con ALLOW_LEGACY_SIGNATURE=1 la firma vieja sigue funcionando", async () => {
    const legacy = createHmac("sha256", SECRET).update(body).digest("hex");
    assert.equal((await send({ "x-webhook-signature": legacy }, { ALLOW_LEGACY_SIGNATURE: "1" })).status, 201);
  });
  it("un nonce inválido (muy corto) se rechaza", async () => {
    assert.equal((await send(signed(nowS(), "corto"))).status, 401);
  });
});
