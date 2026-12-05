import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runInBackground } from "../src/lib/background-task.ts";

describe("runInBackground", () => {
  it("fuera de Cloudflare (sin contexto) espera la tarea", async () => {
    let done = false;
    await runInBackground(new Promise<void>((resolve) => setTimeout(() => { done = true; resolve(); }, 5)));
    assert.equal(done, true);
  });

  it("una tarea que falla no lanza", async () => {
    await runInBackground(Promise.reject(new Error("falla simulada")));
  });
});
