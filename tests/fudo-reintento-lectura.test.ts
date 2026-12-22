import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { publicGet, publicWrite, type FudoEnv } from "../workers/fudo-gateway/src/fudo.ts";

const env = {
  FUDO_PUBLIC_API_URL: "https://fudo.test/v1", FUDO_AUTH_URL: "https://auth.test", FUDO_API_KEY: "k", FUDO_API_SECRET: "s",
  FUDO_KV: { get: async () => "token", put: async () => {} },
} as unknown as FudoEnv;
const realFetch = globalThis.fetch;
const realWarn = console.warn;

function respondWith(statuses: number[]) {
  const calls: string[] = [];
  const warnings: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(url);
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    return new Response(status === 200 ? "{}" : "<h1>Forbidden</h1>", { status, headers: { server: "awselb" } });
  }) as typeof fetch;
  console.warn = (m: string) => { warnings.push(m); };
  return { calls, warnings };
}

describe("fudo-gateway: rechazos pasajeros de Fudo", () => {
  afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; });

  it("un 403 en una lectura se reintenta con espera y queda registrado quién lo rechazó", async () => {
    const { calls, warnings } = respondWith([403, 200]);
    const waits: number[] = [];
    const res = await publicGet(env, "sales?page[size]=1", async (ms) => { waits.push(ms); });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(waits, [1_500]);
    assert.match(warnings[0], /sales 403, reintento 1: server=awselb Forbidden/);
  });

  it("si sigue rechazando se rinde tras dos reintentos; un 404 no se reintenta", async () => {
    const blocked = respondWith([403]);
    assert.equal((await publicGet(env, "sales", async () => {})).status, 403);
    assert.equal(blocked.calls.length, 3);
    const missing = respondWith([404]);
    assert.equal((await publicGet(env, "sales/1", async () => {})).status, 404);
    assert.equal(missing.calls.length, 1);
  });

  it("las escrituras nunca se reintentan ante un 403", async () => {
    const { calls } = respondWith([403]);
    assert.equal((await publicWrite(env, "POST", "sales", {})).status, 403);
    assert.equal(calls.length, 1);
  });
});
