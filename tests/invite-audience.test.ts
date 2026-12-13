/**
 * Campaña «Invitar a crear su cuenta»: quién entra (función pura), el celular argentino y la plantilla nueva sin tocar las anteriores.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { selectInviteAudience } = await import("../src/lib/whatsapp/invite-audience.ts");
const { argentineMobile, phoneKey } = await import("../src/lib/whatsapp/phone.ts");
const { TEMPLATES, metaPayload, templateByName, headerImageUrl } = await import("../src/lib/whatsapp/templates.ts");
const { createWhatsAppClient, WhatsAppApiError } = await import("../src/lib/whatsapp/client.ts");

type Input = Parameters<typeof selectInviteAudience>[0][number];
const base = (over: Partial<Input> & { id: string }): Input => ({
  name: `Cliente ${over.id}`, phone: "+54 9 11 5555-0101", userId: null, optedIn: true, unsubscribed: false, isAnonymous: false, ...over,
});
const keysOf = (clients: Input[], invited: string[] = []) => selectInviteAudience(clients, new Set(invited));

describe("celular argentino", () => {
  it("normaliza las formas habituales y rechaza lo que no cierra", () => {
    for (const ok of ["+54 9 11 5555-0101", "54 11 5555-0101", "011 5555-0101", "11 5555-0101", "11 15 5555-0101", "011 15 5555-0101", "0054 9 11 5555 0101"]) {
      assert.equal(argentineMobile(ok), "5491155550101", ok);
    }
    for (const bad of [null, "", "5555-0101", "+1 415 555 0101", "00 5555 0101", "+54 9 0 1155550101", "abc"]) assert.equal(argentineMobile(bad), null, String(bad));
  });
  it("la clave son los últimos 10 dígitos", () => {
    assert.equal(phoneKey("+54 9 11 5555-0101"), "1155550101");
    assert.equal(phoneKey("123"), null);
  });
});

describe("audiencia de la invitación", () => {
  it("entra quien aceptó, tiene celular válido y no tiene cuenta ni baja", () => {
    const a = keysOf([base({ id: "a" })]);
    assert.deepEqual(a.recipients, [{ clientId: "a", key: "1155550101" }]);
  });

  it("el permiso es obligatorio: sin él nadie entra, ni siquiera con teléfono perfecto", () => {
    const a = keysOf([base({ id: "a", optedIn: false }), base({ id: "b", phone: "11 5555-0202", optedIn: false })]);
    assert.equal(a.recipients.length, 0);
    assert.equal(a.excluded.sin_permiso, 2);
  });

  it("quien tiene cuenta, o comparte teléfono con alguien que la tiene, queda afuera", () => {
    const a = keysOf([
      base({ id: "con-cuenta", userId: "u1" }),
      base({ id: "ficha-fudo", phone: "011 15 5555-0101" }), // mismo celular escrito distinto
      base({ id: "otro", phone: "11 5555-0303" }),
    ]);
    assert.deepEqual(a.recipients.map((r) => r.clientId), ["otro"]);
    assert.equal(a.excluded.con_cuenta, 1);
  });

  it("si cualquier ficha con ese teléfono pidió BAJA, el teléfono queda afuera aunque otra tenga el permiso", () => {
    const a = keysOf([base({ id: "x", unsubscribed: true, optedIn: false }), base({ id: "y" })]);
    assert.equal(a.recipients.length, 0);
    assert.equal(a.excluded.baja, 2);
  });

  it("deja afuera pruebas, anónimos, teléfonos incompletos, ya invitados y repetidos (una sola vez por teléfono)", () => {
    const a = keysOf(
      [
        base({ id: "1", name: "PRUEBA · Nico", phone: "11 5555-0001" }),
        base({ id: "2", isAnonymous: true, phone: "11 5555-0002" }),
        base({ id: "3", phone: "5555-0003" }),
        base({ id: "4", phone: "11 5555-0004" }),
        base({ id: "5", phone: "11 5555-0005" }),
        base({ id: "6", phone: "+54 9 11 5555-0005" }),
      ],
      ["1155550004"],
    );
    assert.deepEqual(a.recipients.map((r) => r.clientId), ["5"]);
    assert.deepEqual({ ...a.excluded }, { con_cuenta: 0, baja: 0, sin_permiso: 0, telefono: 1, ya_invitado: 1, duplicado: 1 });
  });

  it("la audiencia no depende del orden en que llegan las fichas", () => {
    const list = [base({ id: "b", phone: "11 5555-0007" }), base({ id: "a", phone: "11 5555-0007" })];
    assert.deepEqual(keysOf(list).recipients, keysOf([...list].reverse()).recipients);
  });
});

describe("plantilla invitacion_portal", () => {
  const t = templateByName("invitacion_portal")!;

  it("cuerpo, pie, cabecera y botón son los acordados", () => {
    assert.equal(t.category, "MARKETING");
    assert.equal(t.language, "es_AR");
    assert.equal(
      t.body,
      "Hola {{1}}, somos *La Gambeta Pizzería* 🍕\n\nYa podés hacer tus pedidos online: ves la carta con precios al día, guardás tus direcciones y sumás puntos con cada compra.\n\nRegistrate gratis y hacé tu próximo pedido desde acá.",
    );
    assert.equal(t.footer, "Si no querés recibir más mensajes, respondé BAJA.");
    assert.ok(t.footer!.length <= 60);
    assert.deepEqual(t.buttons, [{ type: "URL", text: "Crear mi cuenta", url: "https://pedidos.la-gambeta.com/registro" }]);
    assert.equal(headerImageUrl(t), "https://pedidos.la-gambeta.com/brand/whatsapp-invitacion.png");
  });

  it("el pedido a Meta lleva cabecera con el handle, cuerpo con ejemplo, pie y botón; sin handle falla", () => {
    assert.throws(() => metaPayload(t), /header_handle/);
    const p = metaPayload(t, { headerHandle: "4::abc" });
    assert.deepEqual(p.components.map((c) => c.type), ["HEADER", "BODY", "FOOTER", "BUTTONS"]);
    assert.deepEqual(p.components[0], { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::abc"] } });
    assert.deepEqual(p.components[3], { type: "BUTTONS", buttons: [{ type: "URL", text: "Crear mi cuenta", url: "https://pedidos.la-gambeta.com/registro" }] });
  });

  it("las demás plantillas generan exactamente el mismo pedido que antes", () => {
    const before = (tpl: (typeof TEMPLATES)[number]) => ({
      name: tpl.name, language: tpl.language, category: tpl.category,
      components: [{ type: "BODY", text: tpl.body, example: { body_text: [tpl.example] } }, ...(tpl.footer ? [{ type: "FOOTER", text: tpl.footer }] : [])],
    });
    const others = TEMPLATES.filter((x) => x.name !== "invitacion_portal");
    assert.equal(others.length, 14);
    for (const tpl of others) assert.equal(JSON.stringify(metaPayload(tpl)), JSON.stringify(before(tpl)), tpl.name);
  });
});

describe("cliente de WhatsApp: cabecera e imagen", () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const body = String(url).includes("/uploads") ? { id: "upload:XYZ" } : String(url).includes("upload:XYZ") ? { h: "4::handle" } : { messages: [{ id: "wamid.1" }] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;

  it("sendTemplate con imagen manda la cabecera con link y el cuerpo; sin imagen queda igual que antes", async () => {
    calls.length = 0;
    const wa = createWhatsAppClient({ accessToken: "t", phoneNumberId: "1" }, fetchMock);
    await wa.sendTemplate("5491155550101", "invitacion_portal", "es_AR", ["Juan"], "https://pedidos.la-gambeta.com/brand/x.png");
    await wa.sendTemplate("5491155550101", "promocion", "es_AR", ["Juan", "Hola"]);
    const [a, b] = calls.map((c) => JSON.parse(String(c.init.body)).template.components);
    assert.deepEqual(a, [
      { type: "header", parameters: [{ type: "image", image: { link: "https://pedidos.la-gambeta.com/brand/x.png" } }] },
      { type: "body", parameters: [{ type: "text", text: "Juan" }] },
    ]);
    assert.deepEqual(b, [{ type: "body", parameters: [{ type: "text", text: "Juan" }, { type: "text", text: "Hola" }] }]);
  });

  it("la subida reanudable abre la sesión en la app y manda los bytes con OAuth; sin App ID falla claro", async () => {
    calls.length = 0;
    const wa = createWhatsAppClient({ accessToken: "tok", phoneNumberId: "1", appId: "999" }, fetchMock);
    const handle = await wa.uploadHeaderImage(new Uint8Array([1, 2, 3]).buffer, "image/png", "x.png");
    assert.equal(handle, "4::handle");
    assert.match(calls[0]!.url, /\/999\/uploads\?.*file_length=3.*file_type=image%2Fpng/);
    assert.equal((calls[1]!.init.headers as Record<string, string>).Authorization, "OAuth tok");
    assert.equal((calls[1]!.init.headers as Record<string, string>).file_offset, "0");

    const sinApp = createWhatsAppClient({ accessToken: "tok", phoneNumberId: "1" }, fetchMock);
    await assert.rejects(() => sinApp.uploadHeaderImage(new ArrayBuffer(1), "image/png", "x.png"), (e: unknown) => e instanceof WhatsAppApiError && /App ID/.test(e.message));
  });

  it("el error de Meta conserva su código", async () => {
    const wa = createWhatsAppClient({ accessToken: "t", phoneNumberId: "1" }, (async () => new Response(JSON.stringify({ error: { message: "x", code: 131026 } }), { status: 400 })) as typeof fetch);
    await assert.rejects(() => wa.sendText("5491155550101", "hola"), (e: unknown) => e instanceof WhatsAppApiError && e.code === 131026 && e.status === 400);
  });
});
