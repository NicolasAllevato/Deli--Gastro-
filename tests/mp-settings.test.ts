import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { loadMpConfig, mpStatus, validateMpInput, testMpConnection } = await import("../src/lib/payments/mp-settings.ts");

const stored = (entries: Record<string, string>) => async () => new Map(Object.entries(entries));
const env = { MP_ACCESS_TOKEN: "env-token", MP_WEBHOOK_SECRET: "env-secret", PUBLIC_URL: "https://env.example.com" };

describe("loadMpConfig", () => {
  it("lo guardado gana sobre el entorno", async () => {
    const cfg = await loadMpConfig(env, stored({ mp_access_token: "APP_USR-saved", mp_webhook_secret: "saved-secret" }));
    assert.deepEqual(cfg, { accessToken: "APP_USR-saved", webhookSecret: "saved-secret", baseUrl: "https://env.example.com" });
  });

  it("cada clave cae al entorno si falta o está vacía", async () => {
    const cfg = await loadMpConfig(env, stored({ mp_access_token: "APP_USR-saved", mp_webhook_secret: "  " }));
    assert.equal(cfg?.accessToken, "APP_USR-saved");
    assert.equal(cfg?.webhookSecret, "env-secret");
  });

  it("usa mp_public_url si está guardada", async () => {
    const cfg = await loadMpConfig({}, stored({ mp_access_token: "a", mp_webhook_secret: "b", mp_public_url: "https://x.com" }));
    assert.equal(cfg?.baseUrl, "https://x.com");
  });

  it("es null si falta algo", async () => {
    assert.equal(await loadMpConfig({}, stored({})), null);
    assert.equal(await loadMpConfig({ PUBLIC_URL: "https://x.com" }, stored({ mp_access_token: "a" })), null);
  });

  it("si falla la lectura usa solo el entorno", async () => {
    const cfg = await loadMpConfig(env, async () => {
      throw new Error("boom");
    });
    assert.equal(cfg?.accessToken, "env-token");
  });
});

describe("validateMpInput", () => {
  it("acepta tokens APP_USR- y TEST- y vacío", () => {
    assert.equal(validateMpInput({ accessToken: "APP_USR-1234567890123456-abc" }), null);
    assert.equal(validateMpInput({ accessToken: "TEST-1234567890123456-abc" }), null);
    assert.equal(validateMpInput({}), null);
  });

  it("rechaza prefijo, espacios y longitud", () => {
    assert.ok(validateMpInput({ accessToken: "XYZ-1234567890123456" }));
    assert.ok(validateMpInput({ accessToken: "APP_USR-1234 5678901234567" }));
    assert.ok(validateMpInput({ accessToken: "TEST-corto" }));
    assert.ok(validateMpInput({ webhookSecret: "con espacio 123" }));
    assert.ok(validateMpInput({ webhookSecret: "corta" }));
    assert.equal(validateMpInput({ webhookSecret: "secreto-valido-1" }), null);
  });
});

describe("testMpConnection", () => {
  const ok = async () => new Response("{}", { status: 200 });
  it("ok con 200 y no filtra el cuerpo", async () => {
    const r = await testMpConnection({}, stored({ mp_access_token: "t" }), ok);
    assert.deepEqual(r, { ok: true, message: "Mercado Pago aceptó el Access Token." });
  });
  it("error con 401 y sin token", async () => {
    const bad = async () => new Response("secreto", { status: 401 });
    const r = await testMpConnection({}, stored({ mp_access_token: "t" }), bad);
    assert.equal(r.ok, false);
    assert.ok(!r.message.includes("secreto"));
    assert.equal((await testMpConnection({}, stored({}), ok)).ok, false);
  });
});

describe("mpStatus", () => {
  it("lee una sola vez y marca el origen de cada credencial", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return new Map([["mp_access_token", "TEST-1234567890123456"]]);
    };
    const st = await mpStatus(env, read);
    assert.equal(reads, 1);
    assert.equal(st.tokenSource, "panel");
    assert.equal(st.secretSource, "entorno");
    assert.equal(st.testMode, true);
    assert.equal(st.ready, true);
    assert.equal((await mpStatus({}, async () => new Map())).tokenSource, null);
  });
});
