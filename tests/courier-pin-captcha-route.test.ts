/** El Turnstile del PIN del repartidor se verifica antes de cualquier límite o bloqueo (no gasta intentos). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/app/api/auth/courier-pin/route.ts", import.meta.url), "utf8");
const post = src.slice(src.indexOf("export async function POST"));

describe("POST /api/auth/courier-pin: captcha", () => {
  it("verifica con action courier-pin después del chequeo de origen y antes de límites y lock", () => {
    assert.match(src, /action: "courier-pin"/);
    const order = ["rejectCrossOrigin(req)", "rejectWithoutCaptcha(req)", "rateLimit(", "lock.reserve()"].map((t) => post.indexOf(t));
    assert.ok(order.every((i) => i >= 0), "faltan pasos");
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });

  it("responde 400 y solo se salta en la demo", () => {
    assert.match(src, /status: 400/);
    assert.match(src, /if \(isDemoMode\(\)\) return null/);
  });

  it("el registro valida action registro con hostnames", () => {
    const reg = readFileSync(new URL("../src/app/api/client/registro/route.ts", import.meta.url), "utf8");
    assert.match(reg, /verifyTurnstileStrict/);
    assert.match(reg, /action: "registro"/);
  });
});
