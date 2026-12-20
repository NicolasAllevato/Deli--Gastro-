import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage, LLM } from "../src/lib/agent/types.ts";
import { armarPlantilla, draftBodySchema } from "../src/lib/whatsapp/template-agent.ts";

const good = {
  name: "promo_martes",
  label: "Promo del martes",
  category: "MARKETING",
  body: "¡Hola {{1}}! Los martes tenés 2x1 en pizzas grandes. Pedí por WhatsApp.",
  footer: "Respondé BAJA para no recibir más promociones.",
  purpose: "Promo semanal",
};
const bad = { ...good, body: "¡Hola {{1}}! Tu código es {{2}}, usalo cuando quieras." };

function fakeLlm(replies: string[]) {
  const calls: Array<readonly ChatMessage[]> = [];
  const llm: LLM = {
    chat: async (messages) => {
      calls.push(messages);
      const content = replies[Math.min(calls.length - 1, replies.length - 1)];
      return { message: { role: "assistant", content }, tokens: 1000, usage: { promptTokens: 800, completionTokens: 200 } };
    },
  };
  return { llm, calls };
}

describe("armarPlantilla", () => {
  it("devuelve el borrador a la primera si es válido, con tokens y costo", async () => {
    const { llm, calls } = fakeLlm([JSON.stringify(good)]);
    const r = await armarPlantilla("promo de los martes 2x1", llm, "gpt-6-luna");
    assert.equal(r.ok, true);
    assert.equal(calls.length, 1);
    if (r.ok) {
      assert.equal(r.draft.name, "promo_martes");
      assert.equal(r.tokens, 1000);
      assert.ok(r.costUsd > 0);
    }
  });

  it("acepta JSON dentro de un bloque de código y normaliza el pie vacío", async () => {
    const { llm } = fakeLlm(["```json\n" + JSON.stringify({ ...good, category: "UTILITY", footer: "  ", body: "¡Hola {{1}}! Tu pedido ya está en camino, llega pronto." }) + "\n```"]);
    const r = await armarPlantilla("aviso de pedido", llm, "gpt-6-luna");
    assert.equal(r.ok && r.draft.footer, null);
  });

  it("reintenta una vez contando los errores y acumula el costo", async () => {
    const { llm, calls } = fakeLlm([JSON.stringify(bad), JSON.stringify(good)]);
    const r = await armarPlantilla("promo", llm, "gpt-6-luna");
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    const last = calls[1].at(-1);
    assert.match(last?.content ?? "", /única variable/);
    assert.equal(r.tokens, 2000);
  });

  it("si el reintento también falla devuelve los errores y no sigue pidiendo", async () => {
    const { llm, calls } = fakeLlm([JSON.stringify(bad), "no es json"]);
    const r = await armarPlantilla("promo", llm, "gpt-6-luna");
    assert.equal(r.ok, false);
    assert.equal(calls.length, 2);
    if (!r.ok) assert.ok(r.errors.length > 0);
  });
});

describe("draftBodySchema", () => {
  it("pide entre 5 y 1000 caracteres", () => {
    assert.equal(draftBodySchema.safeParse({ texto: "hola" }).success, false);
    assert.equal(draftBodySchema.safeParse({ texto: "x".repeat(1001) }).success, false);
    assert.equal(draftBodySchema.safeParse({ texto: "promo de martes" }).success, true);
  });
});
