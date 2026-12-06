import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { finishCourierLogin } from "../src/lib/auth/courier-login-flow.ts";

describe("finishCourierLogin", () => {
  it("libera el intento solo después de crear la sesión", async () => {
    const calls: string[] = [];
    const err = await finishCourierLogin(
      { success: async () => void calls.push("success") },
      async () => { calls.push("session"); return null; },
    );
    assert.equal(err, null);
    assert.deepEqual(calls, ["session", "success"]);
  });

  it("si la sesión falla no libera el intento y devuelve el error", async () => {
    let released = false;
    const err = await finishCourierLogin(
      { success: async () => { released = true; } },
      async () => "No se pudo iniciar sesión.",
    );
    assert.equal(err, "No se pudo iniciar sesión.");
    assert.equal(released, false);
  });

  it("si startSession lanza, no libera el intento y propaga el error", async () => {
    let released = false;
    await assert.rejects(
      finishCourierLogin(
        { success: async () => { released = true; } },
        async () => { throw new Error("boom"); },
      ),
      /boom/,
    );
    assert.equal(released, false);
  });

  it("si success lanza, el ingreso sigue OK (la sesión ya se creó)", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const err = await finishCourierLogin(
        { success: async () => { throw new Error("kv caído"); } },
        async () => null,
      );
      assert.equal(err, null);
    } finally {
      console.error = original;
    }
  });
});
