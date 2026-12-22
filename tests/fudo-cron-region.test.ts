import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readCronRun, signCronRun } from "../workers/fudo-gateway/src/cron-entry.ts";

const SECRET = "secreto";
const NOW = Date.UTC(2026, 11, 22, 1, 0);

describe("fudo-gateway: el cron se llama a sí mismo con una corrida firmada", () => {
  it("acepta la corrida que firma el propio Worker", async () => {
    const { body, signature } = await signCronRun(NOW, SECRET);
    assert.deepEqual(await readCronRun(body, signature, SECRET, NOW + 2_000), { scheduledTime: NOW });
  });

  it("rechaza sin firma, con otra clave, alterada o repetida más tarde", async () => {
    const { body, signature } = await signCronRun(NOW, SECRET);
    const status = async (b: string, s: string | null, at = NOW) => {
      const run = await readCronRun(b, s, SECRET, at);
      return "error" in run ? run.status : 200;
    };
    assert.equal(await status(body, null), 401);
    assert.equal(await status(body, (await signCronRun(NOW, "otra")).signature), 401);
    assert.equal(await status(JSON.stringify({ scheduledTime: NOW + 1 }), signature), 401);
    assert.equal(await status(body, signature, NOW + 6 * 60_000), 400);
  });
});
