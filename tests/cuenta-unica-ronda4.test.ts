/**
 * Cuenta única, ronda 4: una cuenta atada a Fudo no puede cambiar su teléfono para vincular otro número, y el aviso por WhatsApp al número unido.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const link = await import("../src/lib/data/client-link.ts");
const { updateClient } = await import("../src/lib/data/clients.ts");
const { ForbiddenError } = await import("../src/lib/data/actor.ts");
const { linkedNoticeText, sendLinkedNotice } = await import("../src/lib/whatsapp/link-notice.ts");

const SECRET = "secreto-de-prueba";
const T0 = new Date("2026-12-14T15:00:00.000Z");
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const opts = (ms = 0) => ({ secret: SECRET, now: at(ms) });
const PHONE = "5491155551234";
const ana = { kind: "cliente", userId: "u-ana" } as const;

let db: ReturnType<typeof createTestDb>;
const one = (sql: string, ...p: Array<string | number | null>) => ({ ...(db.raw.prepare(sql).get(...p) as Record<string, unknown>) });

beforeEach(() => {
  db = createTestDb();
  db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-ana', 'ana.perez@correo.com', 'cliente', 'Ana Pérez', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, source, fudo_customer_id) VALUES ('acc', 'u-ana', 'Ana Pérez', '+5491100000000', '1100000000', 'app', 77)`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone) VALUES ('conv1', '${PHONE}')`);
});

describe("cuenta con fudo_customer_id ajeno", () => {
  it("no puede cambiar su teléfono y, sin cambiarlo, no puede vincular otro número", async () => {
    await assert.rejects(updateClient(db, ana, "acc", { phone: `+${PHONE}` }), ForbiddenError);
    assert.equal(one("SELECT phone FROM clients WHERE id = 'acc'").phone, "+5491100000000");
    const r = await link.createLinkCode(db, ana, opts());
    assert.ok(r.ok);
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: r.code }, opts(10))).kind, "fudo_mismatch");
  });

  it("reenviar el mismo teléfono no es un cambio; otros campos siguen editables", async () => {
    assert.equal(await updateClient(db, ana, "acc", { phone: "+54 9 11 0000-0000", name: "Ana P." }), true);
    assert.equal(one("SELECT name FROM clients WHERE id = 'acc'").name, "Ana P.");
  });

  it("una cuenta común sí cambia su teléfono", async () => {
    db.raw.exec(`UPDATE clients SET fudo_customer_id = NULL WHERE id = 'acc'`);
    assert.equal(await updateClient(db, ana, "acc", { phone: `+${PHONE}` }), true);
  });
});

describe("aviso por WhatsApp al número unido", () => {
  const deps = (sent: Array<{ to: string; body: string }>, fail = false) => ({
    provider: "meta" as const,
    openwa: null,
    meta: {
      sendText: async (to: string, body: string) => {
        if (fail) throw new Error("meta caída");
        sent.push({ to, body });
        return "wamid.1";
      },
      sendTemplate: async () => "t",
      listTemplates: async () => [],
    },
    openwaClient: () => ({ sendText: async () => "x" }),
  });

  it("el texto tapa nombre y mail e incluye DESVINCULAR", () => {
    const t = linkedNoticeText("Ana Pérez", "ana.perez@correo.com");
    assert.match(t, /cuenta de A••• \(a•••@…\)/);
    assert.match(t, /DESVINCULAR/);
    assert.doesNotMatch(t, /Pérez|correo/);
  });

  it("se manda al número unido dentro de la ventana", async () => {
    const sent: Array<{ to: string; body: string }> = [];
    assert.equal(await sendLinkedNotice(deps(sent), { phone: PHONE, name: "Ana Pérez", email: "ana@correo.com", now: T0 }), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, PHONE);
  });

  it("si falla el envío no tira: devuelve false", async () => {
    assert.equal(await sendLinkedNotice(deps([], true), { phone: PHONE, name: "Ana", email: "a@b.c" }), false);
  });
});
