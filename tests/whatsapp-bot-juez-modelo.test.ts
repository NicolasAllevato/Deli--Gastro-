import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { LEARNING_MODEL, openAiJudge } from "../workers/whatsapp-bot/src/learning/nightly.ts";

describe("juez nocturno: gpt-6-luna", () => {
  it("usa gpt-6-luna con max_completion_tokens, sin temperature ni max_tokens, y mantiene json_object", async () => {
    let body: Record<string, unknown> = {};
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: { total_tokens: 7 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await openAiJudge("sk-test", fakeFetch)("sistema JSON", "usuario");
    assert.deepEqual(out, { content: "{}", tokens: 7 });
    assert.equal(LEARNING_MODEL, "gpt-6-luna");
    assert.equal(body.model, "gpt-6-luna");
    assert.equal(body.max_completion_tokens, 1200);
    assert.equal(body.reasoning_effort, "none");
    assert.equal("max_tokens" in body, false);
    assert.equal("temperature" in body, false);
    assert.deepEqual(body.response_format, { type: "json_object" });
  });
});
