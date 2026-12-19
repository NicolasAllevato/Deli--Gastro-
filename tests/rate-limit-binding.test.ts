import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { rateLimitWith } = await import("../src/utils/rate-limit.ts");
type Binding = import("../src/utils/rate-limit.ts").RateLimiterBinding;

function fakeBinding(hit: (max: number, windowMs: number) => Promise<boolean>) {
  const names: string[] = [];
  const binding: Binding = {
    idFromName: (name) => {
      names.push(name);
      return name;
    },
    get: () => ({ hit }),
  };
  return { binding, names };
}

describe("rateLimit con Durable Object", () => {
  const errors: unknown[][] = [];
  const original = console.error;
  beforeEach(() => {
    errors.length = 0;
    console.error = (...args: unknown[]) => void errors.push(args);
  });
  afterEach(() => {
    console.error = original;
  });

  it("usa el binding con la clave identifier|max|ventana y devuelve su veredicto", async () => {
    const calls: [number, number][] = [];
    const { binding, names } = fakeBinding(async (max, windowMs) => {
      calls.push([max, windowMs]);
      return false;
    });
    const deps = { getBinding: async () => binding, timeoutMs: 100 };
    assert.equal(await rateLimitWith(deps, "login:1.2.3.4", 5, 60_000), false);
    assert.deepEqual(names, ["login:1.2.3.4|5|60000"]);
    assert.deepEqual(calls, [[5, 60_000]]);
  });

  it("sin binding limita en memoria", async () => {
    const deps = { getBinding: async () => null, timeoutMs: 100 };
    assert.equal(await rateLimitWith(deps, "mem-a", 1, 60_000), true);
    assert.equal(await rateLimitWith(deps, "mem-a", 1, 60_000), false);
  });

  it("si el objeto falla cae a memoria y no loguea la clave", async () => {
    const { binding } = fakeBinding(async () => {
      throw new Error("boom 203.0.113.9");
    });
    const deps = { getBinding: async () => binding, timeoutMs: 100 };
    assert.equal(await rateLimitWith(deps, "falla-203.0.113.9", 1, 60_000), true);
    assert.equal(await rateLimitWith(deps, "falla-203.0.113.9", 1, 60_000), false);
    assert.equal(errors.length, 2);
    assert.ok(!JSON.stringify(errors).includes("203.0.113.9"));
  });

  it("si el objeto tarda más del tope cae a memoria", async () => {
    const { binding } = fakeBinding(() => new Promise<boolean>(() => {}));
    const deps = { getBinding: async () => binding, timeoutMs: 20 };
    assert.equal(await rateLimitWith(deps, "lento-9.9.9.9", 1, 60_000), true);
    assert.equal(await rateLimitWith(deps, "lento-9.9.9.9", 1, 60_000), false);
    assert.equal(errors.length, 2);
    assert.ok(!JSON.stringify(errors).includes("9.9.9.9"));
  });
});

it("sin binding en producción avisa una sola vez y sin la clave", async () => {
  const env = process.env as Record<string, string | undefined>;
  const previousEnv = env.NODE_ENV;
  const previousError = console.error;
  const logged: string[] = [];
  env.NODE_ENV = "production";
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    const deps = { getBinding: async () => null, timeoutMs: 50 };
    await rateLimitWith(deps, "203.0.113.77", 5, 60_000);
    await rateLimitWith(deps, "203.0.113.77", 5, 60_000);
  } finally {
    console.error = previousError;
    env.NODE_ENV = previousEnv;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /RATE_LIMITER/);
  assert.ok(!logged[0].includes("203.0.113.77"));
});
