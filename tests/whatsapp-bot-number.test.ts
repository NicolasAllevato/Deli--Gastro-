import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveBotNumber } from "../src/lib/whatsapp/bot-number-provider.ts";
import { createOpenWAAdmin } from "../src/lib/whatsapp/openwa-admin.ts";

const CFG = { url: "https://wa.x", apiKey: "k", sessionId: "s" };
const sessionFetch = (body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe("número del bot según proveedor", () => {
  const sources = (provider: "meta" | "openwa") => ({
    provider: async () => provider,
    meta: async () => "+54 9 11 3084-8283",
    openwa: async () => "5491155550101",
  });

  it("Meta: usa el número de Meta", async () => {
    assert.equal(await resolveBotNumber(sources("meta")), "+54 9 11 3084-8283");
  });

  it("OpenWA: usa el número de la sesión y no consulta a Meta", async () => {
    let metaCalls = 0;
    const out = await resolveBotNumber({ ...sources("openwa"), meta: async () => { metaCalls++; return "x"; } });
    assert.equal(out, "5491155550101");
    assert.equal(metaCalls, 0);
  });

  it("OpenWA sin sesión conectada: null (sin enlace)", async () => {
    assert.equal(await resolveBotNumber({ ...sources("openwa"), openwa: async () => null }), null);
  });
});

describe("connectedPhone de OpenWA", () => {
  it("conectada: devuelve solo dígitos", async () => {
    const admin = createOpenWAAdmin(CFG, sessionFetch({ status: "ready", phone: "+54 9 11 5555-0101" }));
    assert.equal(await admin.connectedPhone(), "5491155550101");
  });

  it("no conectada o sin número: null", async () => {
    assert.equal(await createOpenWAAdmin(CFG, sessionFetch({ status: "qr_ready", phone: "5491155550101" })).connectedPhone(), null);
    assert.equal(await createOpenWAAdmin(CFG, sessionFetch({ status: "connected" })).connectedPhone(), null);
  });

  it("session() sigue enmascarando el número", async () => {
    const info = await createOpenWAAdmin(CFG, sessionFetch({ status: "connected", phone: "5491155550101" })).session();
    assert.ok(info.phone && !info.phone.includes("5491155550101"));
  });
});
