import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCachedNumberReader } from "../src/lib/cached-number-reader.ts";

describe("lector de número con caché y timeout", () => {
  it("cachea el número 10 min", async () => {
    let t = 0;
    let calls = 0;
    const get = createCachedNumberReader({ read: async () => { calls++; return "+54 9 11 3084-8283"; }, onError: () => {}, now: () => t });
    assert.equal(await get(), "+54 9 11 3084-8283");
    t = 9 * 60_000;
    await get();
    assert.equal(calls, 1);
    t = 10 * 60_000 + 1;
    await get();
    assert.equal(calls, 2);
  });

  it("cachea null 1 min", async () => {
    let t = 0;
    let calls = 0;
    const get = createCachedNumberReader({ read: async () => { calls++; return null; }, onError: () => {}, now: () => t });
    await get();
    t = 59_000;
    await get();
    assert.equal(calls, 1);
    t = 61_000;
    await get();
    assert.equal(calls, 2);
  });

  it("si la lectura falla devuelve null, avisa una vez y cachea 1 min", async () => {
    let t = 0;
    let calls = 0;
    const errors: unknown[] = [];
    const get = createCachedNumberReader({ read: async () => { calls++; throw new Error("meta caído"); }, onError: (e) => errors.push(e), now: () => t });
    assert.equal(await get(), null);
    assert.equal(await get(), null);
    assert.equal(calls, 1);
    assert.equal(errors.length, 1);
  });

  it("si la lectura pasa del límite devuelve null y avisa", async () => {
    const errors: unknown[] = [];
    const get = createCachedNumberReader({ read: () => new Promise(() => {}), onError: (e) => errors.push(e), timeoutMs: 20 });
    assert.equal(await get(), null);
    assert.equal(errors.length, 1);
    assert.match((errors[0] as Error).message, /timeout/);
  });
});
