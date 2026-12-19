import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { lookupFirst, LOOKUP_FIRST_ERROR } from "../workers/whatsapp-bot/src/bot/lookup-first.ts";
import type { BotTool } from "../workers/whatsapp-bot/src/ai/responder.ts";

function fakeTools(names: string[]): { tools: BotTool[]; calls: string[] } {
  const calls: string[] = [];
  const tools = names.map((name): BotTool => ({
    name, description: name, parameters: { type: "object", properties: {} },
    run: async () => { calls.push(name); return { ok: true, from: name }; },
  }));
  return { tools, calls };
}

const handoff = (tools: BotTool[], reason: string) => tools.find((t) => t.name === "handoff_to_human")!.run({ reason });
const call = (tools: BotTool[], name: string) => tools.find((t) => t.name === name)!.run({});

describe("lookupFirst: buscar antes de derivar una consulta", () => {
  it("la primera derivación de consulta sin búsqueda se rechaza y no llega a la herramienta real", async () => {
    const { tools, calls } = fakeTools(["get_business_info", "get_categoria", "handoff_to_human"]);
    const wrapped = lookupFirst(tools);
    const out = (await handoff(wrapped, "consulta: ¿tienen pastas?")) as { ok: boolean; error: string };
    assert.equal(out.ok, false);
    assert.equal(out.error, LOOKUP_FIRST_ERROR);
    assert.match(out.error, /get_business_info/);
    assert.match(out.error, /no lo trabajamos/);
    assert.deepEqual(calls, []);
  });

  it("la segunda derivación pasa", async () => {
    const { tools, calls } = fakeTools(["get_business_info", "handoff_to_human"]);
    const wrapped = lookupFirst(tools);
    await handoff(wrapped, "consulta: a");
    assert.deepEqual(await handoff(wrapped, "consulta: a"), { ok: true, from: "handoff_to_human" });
    assert.deepEqual(calls, ["handoff_to_human"]);
  });

  it("aunque ya haya buscado, la primera derivación vuelve para que revise los resultados", async () => {
    const { tools, calls } = fakeTools(["get_business_info", "get_categoria", "handoff_to_human"]);
    const wrapped = lookupFirst(tools);
    await call(wrapped, "get_categoria");
    const out = (await handoff(wrapped, "consulta: ¿tienen pastas?")) as { ok: boolean; error: string };
    assert.equal(out.ok, false);
    assert.match(out.error, /ya tenés la respuesta/);
    await handoff(wrapped, "consulta: ¿tienen pastas?");
    assert.deepEqual(calls, ["get_categoria", "handoff_to_human"]);
  });

  it("reclamos y pedidos de persona pasan siempre, sin buscar", async () => {
    const { tools } = fakeTools(["get_business_info", "handoff_to_human"]);
    const wrapped = lookupFirst(tools);
    assert.deepEqual(await handoff(wrapped, "el pedido llegó frío"), { ok: true, from: "handoff_to_human" });
    assert.deepEqual(await handoff(wrapped, "pide hablar con una persona"), { ok: true, from: "handoff_to_human" });
  });

  it("cada turno arranca de cero: el estado no se comparte entre llamadas a lookupFirst", async () => {
    const { tools } = fakeTools(["get_menu", "handoff_to_human"]);
    const turnoA = lookupFirst(tools);
    await call(turnoA, "get_menu");
    const turnoB = lookupFirst(tools);
    assert.equal(((await handoff(turnoB, "consulta: y")) as { ok: boolean }).ok, false);
  });

  it("sin herramientas de búsqueda disponibles no frena nada", async () => {
    const { tools } = fakeTools(["handoff_to_human"]);
    const wrapped = lookupFirst(tools);
    assert.equal(wrapped, tools);
    assert.deepEqual(await handoff(wrapped, "consulta: z"), { ok: true, from: "handoff_to_human" });
  });

  it("conserva nombre, descripción, parámetros y tope de resultado de las herramientas", () => {
    const { tools } = fakeTools(["get_menu", "handoff_to_human", "quote_order"]);
    tools[0].maxResultChars = 123;
    const wrapped = lookupFirst(tools);
    assert.deepEqual(wrapped.map((t) => t.name), ["get_menu", "handoff_to_human", "quote_order"]);
    assert.equal(wrapped[0].maxResultChars, 123);
    assert.equal(wrapped[2], tools[2]);
  });
});
