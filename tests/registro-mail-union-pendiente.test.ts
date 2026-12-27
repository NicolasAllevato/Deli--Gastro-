/** Si no se puede saber a qué WhatsApp se unirá la cuenta, el mail de confirmación no sale sin los 4 dígitos: no sale. */
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import type { SqlDatabase } from "../src/lib/data/sql.ts";

const { pendingSignupLast4App } = await import("../src/lib/data/client-link-app.ts");
const { sendVerificationEmail } = await import("../src/lib/email/auth-mail.ts");

const failing = (message: string) => async (): Promise<SqlDatabase> => { throw new Error(message); };

describe("lectura de la unión pendiente para el mail", () => {
  it("un fallo de lectura se propaga", async () => {
    await assert.rejects(pendingSignupLast4App("ana@example.test", failing("D1_ERROR: caído")));
  });

  it("sin la migración de vinculación no hay unión posible: null", async () => {
    assert.equal(await pendingSignupLast4App("ana@example.test", failing("no such table: client_link_codes")), null);
  });

  async function send(lookup: () => Promise<string | null>) {
    const previous = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = "clave-de-prueba";
    const fetched = mock.method(globalThis, "fetch", async () => new Response("{}"));
    const logged = mock.method(console, "error", () => {});
    try {
      await sendVerificationEmail("ana@example.test", "https://pedidos.example.test/api/auth/verify-email?token=t", lookup);
      return { sent: fetched.mock.calls.map((c) => String((c.arguments[1] as RequestInit).body)), log: logged.mock.calls.map((c) => c.arguments.join(" ")).join("\n") };
    } finally {
      mock.restoreAll();
      if (previous === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previous;
    }
  }

  it("si la lectura falla no se manda el mail, no tira y el registro no lleva mail ni teléfono", async () => {
    const { sent, log } = await send(async () => { throw new Error("fallo con ana@example.test y 1155550142"); });
    assert.equal(sent.length, 0);
    assert.match(log, /no se manda el mail/);
    assert.doesNotMatch(log, /ana@example\.test|1155550142/);
  });

  it("con la lectura bien, el mail sale con los 4 dígitos", async () => {
    const { sent } = await send(async () => "0142");
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /termina en 0142/);
  });
});
