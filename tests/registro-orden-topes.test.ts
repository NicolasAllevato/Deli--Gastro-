/** El tope global del registro se consume al final: pedidos vacíos o sin captcha no pueden apagar el alta para todos. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/app/api/client/registro/route.ts", import.meta.url), "utf8");
const post = src.slice(src.indexOf("export async function POST"));

describe("POST /api/client/registro: orden de los topes", () => {
  it("tope por IP, validación, captcha y recién después el tope global", () => {
    const order = ["`registro:${ip}`", "clientSignupSchema.safeParse", "verifyTurnstileStrict", '"registro:global"'].map((t) => post.indexOf(t));
    assert.ok(order.every((i) => i >= 0), "faltan pasos");
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });
});
