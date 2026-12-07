/**
 * «Datos del local»: dirección editable (app, bot, avisos) y publicación al sitio (PUT /business).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import "./helpers/alias.ts";
import {
  DEFAULT_LOCAL_ADDRESS, localAddressFrom, pickupStepCopy, pickupSubtitle,
} from "../src/lib/fulfillment.ts";
import { localConfigFields } from "../src/lib/local-config.ts";
import * as P from "../src/lib/auth/permissions.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import {
  isPickupSummary, renderCashConfirmation, renderQuoteSummary, askFulfillmentAt,
} from "../workers/whatsapp-bot/src/orders/flow.ts";
import { buildResponderPrompt } from "../workers/whatsapp-bot/src/bot/prompts.ts";
import { renderStatusReply } from "../workers/whatsapp-bot/src/bot/turn.ts";
import {
  businessPatchFrom, diffBusiness, whatsappDigits, openingHoursFrom, publishBusiness, previewBusiness, businessLine, SITE_BUSINESS_KEYS,
} from "../src/lib/gambeta/business.ts";
import { createGambetaClient } from "../src/lib/gambeta/client.ts";
const { paramsFor } = await import("../src/lib/whatsapp/notify.ts");
type Target = Parameters<typeof paramsFor>[1];

const NEW_ADDRESS = "Av. Corrientes 1234";

describe("fulfillment con dirección por parámetro", () => {
  it("usa la dirección recibida y por defecto Paraguay 4402", () => {
    const base = { label: "x", hint: "y" };
    assert.match(pickupStepCopy("En Camino", base).hint, /Paraguay 4402/);
    assert.match(pickupStepCopy("En Camino", base, NEW_ADDRESS).hint, /Corrientes 1234/);
    assert.equal(pickupSubtitle("En Camino", 5, NEW_ADDRESS), `Listo para retirar en ${NEW_ADDRESS}`);
    assert.match(pickupSubtitle("En Camino", 5)!, /Paraguay 4402/);
  });

  it("localAddressFrom recorta y cae al valor por defecto si falta o está vacío", () => {
    assert.equal(localAddressFrom({}), DEFAULT_LOCAL_ADDRESS);
    assert.equal(localAddressFrom(null), DEFAULT_LOCAL_ADDRESS);
    assert.equal(localAddressFrom({ local_direccion: "   " }), DEFAULT_LOCAL_ADDRESS);
    assert.equal(localAddressFrom({ local_direccion: 5 }), DEFAULT_LOCAL_ADDRESS);
    assert.equal(localAddressFrom({ local_direccion: `  ${NEW_ADDRESS} ` }), NEW_ADDRESS);
  });
});

describe("claves de /api/config", () => {
  const schema = z.object(localConfigFields).strict();
  it("acepta dirección, teléfono; el teléfono puede ir vacío", () => {
    assert.equal(schema.safeParse({ local_direccion: NEW_ADDRESS, local_telefono: "" }).success, true);
    assert.equal(schema.safeParse({ local_horarios_texto: "Lun a Dom" }).success, false);
  });
  it("rechaza dirección vacía, textos largos y tipos inválidos", () => {
    assert.equal(schema.safeParse({ local_direccion: "  " }).success, false);
    assert.equal(schema.safeParse({ local_telefono: "x".repeat(121) }).success, false);
  });
  it("los permisos: las claves van con Comunicación y Configuración", () => {
    const comunicacion = P.staffAccessOf({ staff_role: "gerente" });
    const ninguno = P.staffAccessOf({ staff_role: "cajero" });
    assert.equal(P.canWriteConfigKeys(comunicacion, ["local_direccion", "local_telefono", "dias_abierto"]), true);
    assert.equal(P.canWriteConfigKeys(ninguno, ["local_direccion"]), false);
  });
});

describe("bot: localAddress", () => {
  it("settingsFromConfig la lee y usa Paraguay 4402 por defecto", () => {
    assert.equal(settingsFromConfig({}).localAddress, "Paraguay 4402");
    assert.equal(settingsFromConfig({ local_direccion: NEW_ADDRESS }).localAddress, NEW_ADDRESS);
  });

  const quote = { lines: [{ name: "Muzza", qty: 1, price: 1000 }], subtotal: 1000, delivery_fee: 0, total: 1000, resolved_address: "", fulfillment: "pickup" };
  it("el resumen, la confirmación y las preguntas usan la dirección configurada", () => {
    const summary = renderQuoteSummary(quote, undefined, 20, NEW_ADDRESS)!;
    assert.match(summary, /Para retirar en el local \(Av\. Corrientes 1234\)/);
    assert.equal(isPickupSummary(summary), true);
    assert.match(renderCashConfirmation("#A1", 1000, 20, true, NEW_ADDRESS), /Te esperamos en Av\. Corrientes 1234/);
    assert.match(askFulfillmentAt(NEW_ADDRESS), /Av\. Corrientes 1234/);
    assert.match(renderStatusReply({ found: true, order_code: "#A", status: "En Camino", fulfillment: "pickup" }, 30, NEW_ADDRESS)!, /retirar en Av\. Corrientes 1234/);
  });

  it("el prompt de pedidos nombra la dirección configurada", () => {
    const settings = settingsFromConfig({ agente_activo: true, bot_orders_enabled: true, local_direccion: NEW_ADDRESS });
    const prompt = buildResponderPrompt(settings, "pedido_nuevo", null, false);
    assert.ok(prompt.includes(`el local está en ${NEW_ADDRESS}`));
    assert.ok(!prompt.includes("__LOCAL__") && !prompt.includes("Paraguay 4402"));
  });
});

describe("avisos de WhatsApp (notify)", () => {
  it("«listo para retirar» manda la dirección configurada", () => {
    const target = { order: { fulfillment: "pickup", id: "11111111-1111-4111-8111-111111111111", total: 1000 }, name: "Juan", conversation: {} } as unknown as Target;
    const out = paramsFor("En Camino", target, 30, NEW_ADDRESS)!;
    assert.equal(out[0], "pedido_listo_retiro");
    assert.equal(out[1][2], NEW_ADDRESS);
  });
});

describe("datos del local para el sitio", () => {
  const config = { local_direccion: NEW_ADDRESS, local_telefono: "4444-5555", horario_apertura: "12:00", horario_cierre: "23:30", local_lat: -34.6, local_lng: -58.4, google_maps_url: "https://maps.google.com/?q=x" };

  const localWa = { ...config, local_telefono: "+54 9 11 5555-1234" };

  it("arma los campos del contrato y omite los vacíos", () => {
    const patch = businessPatchFrom(config, "+54 9 11 3084-8283");
    assert.deepEqual(patch, {
      address: NEW_ADDRESS, phone: "4444-5555", whatsapp_link_number: "5491130848283",
      opening_hours: [{ days: "Todos los días", time: "12:00-23:30" }],
      map_lat: -34.6, map_lng: -58.4, maps_url: "https://maps.google.com/?q=x",
    });
    assert.deepEqual(Object.keys(businessPatchFrom({})).sort(), ["address", "opening_hours"]);
  });

  it("local + Meta: muestra el número del local y el enlace va al del bot", () => {
    const patch = businessPatchFrom(localWa, "+54 9 11 3084-8283");
    assert.equal(patch.whatsapp_number, "5491155551234");
    assert.equal(patch.whatsapp_link_number, "5491130848283");
  });

  it("local + OpenWA conectado: el enlace va al número conectado", () => {
    const patch = businessPatchFrom(localWa, "5491199998888");
    assert.equal(patch.whatsapp_number, "5491155551234");
    assert.equal(patch.whatsapp_link_number, "5491199998888");
  });

  it("OpenWA desconectado o número inválido: enlace null para que el sitio use el del local", () => {
    assert.equal(businessPatchFrom(localWa, null).whatsapp_link_number, null);
    assert.equal(businessPatchFrom(localWa, "12345").whatsapp_link_number, null);
    assert.equal(whatsappDigits("+54 11 3084-8283"), "5491130848283");
  });

  it("local_telefono inválido: no manda whatsapp_number", () => {
    assert.ok(!("whatsapp_number" in businessPatchFrom(config, "+54 9 11 3084-8283")));
    assert.ok(!("whatsapp_number" in businessPatchFrom({ ...config, local_telefono: "" }, null)));
  });

  it("cambiar de proveedor republica los datos del local", () => {
    assert.equal(SITE_BUSINESS_KEYS.has("whatsapp_proveedor"), true);
  });

  it("local_telefono de 10 dígitos de celular argentino sin prefijo se normaliza", () => {
    assert.equal(businessPatchFrom({ ...config, local_telefono: "11 3084-8283" }).whatsapp_number, "5491130848283");
    assert.equal(businessPatchFrom({ ...config, local_telefono: "011 3084-8283" }).whatsapp_number, "5491130848283");
    assert.equal(businessPatchFrom({ ...config, local_telefono: "4444-555" }).whatsapp_number, undefined);
  });

  it("si el proveedor tarda más del tope no se manda el enlace y se publica igual", async () => {
    const calls: Array<{ method: string; body: unknown }> = [];
    const fetchImpl = (async (_u: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const slow = { readConfig: async () => config, readWhatsappNumber: () => new Promise<string>((r) => setTimeout(() => r("+54 9 11 3084-8283"), 500)) };
    const out = await publishBusiness(createGambetaClient({ apiKey: "k", fetchImpl }), slow, 20);
    assert.equal(out.status, "publicado");
    assert.ok(!("whatsapp_link_number" in (calls.find((c) => c.method === "PUT")!.body as object)));
  });

  it("sin poder leer el proveedor (undefined) no toca el enlace", () => {
    assert.ok(!("whatsapp_link_number" in businessPatchFrom(localWa)));
  });

  it("diff: el enlace null se manda solo si el sitio tiene uno", () => {
    const patch = businessPatchFrom(localWa, null);
    const same = { address: NEW_ADDRESS, phone: "+54 9 11 5555-1234", whatsapp_number: "5491155551234", opening_hours: [{ days: "Todos los días", time: "12:00-23:30" }], map_lat: -34.6, map_lng: -58.4, maps_url: "https://maps.google.com/?q=x" };
    assert.deepEqual(diffBusiness(patch, { ...same, whatsapp_link_number: null }), {});
    assert.deepEqual(diffBusiness(patch, { ...same, whatsapp_link_number: "5491130848283" }), { whatsapp_link_number: null });
    assert.deepEqual(diffBusiness(businessPatchFrom(localWa, "5491130848283"), { ...same, whatsapp_link_number: null }), { whatsapp_link_number: "5491130848283" });
  });

  it("los horarios salen de días + apertura/cierre (el texto libre se ignora)", () => {
    const base = { horario_apertura: "12:00", horario_cierre: "23:30", local_horarios_texto: "Lun a Jue 11:00 a 23:00" };
    assert.deepEqual(openingHoursFrom({ ...base, dias_abierto: [2, 3, 4, 5, 6, 0] }), [{ days: "Martes a Domingos", time: "12:00-23:30" }]);
    assert.deepEqual(openingHoursFrom({ ...base, dias_abierto: "[1,2,3,4,5]" }), [{ days: "Lunes a Viernes", time: "12:00-23:30" }]);
    assert.deepEqual(openingHoursFrom({ ...base, dias_abierto: [1, 3, 5] }), [{ days: "Lunes, Miércoles y Viernes", time: "12:00-23:30" }]);
    assert.deepEqual(openingHoursFrom({}), [{ days: "Todos los días", time: "11:00-23:00" }]);
  });

  it("diff: manda solo lo que cambió contra lo publicado", () => {
    const patch = businessPatchFrom(config, "+54 9 11 3084-8283");
    const current = { address: NEW_ADDRESS, phone: "otro", whatsapp_link_number: "5491130848283", opening_hours: [{ days: "Todos los días", time: "12:00-23:30" }], map_lat: -34.6, map_lng: -58.4, maps_url: "https://maps.google.com/?q=x", instagram: "@x" };
    assert.deepEqual(diffBusiness(patch, current), { phone: "4444-5555" });
    assert.deepEqual(diffBusiness(patch, { ...current, phone: "4444-5555" }), {});
  });

  function fakeSite(current: Record<string, unknown>) {
    const calls: Array<{ method: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      assert.ok(String(url).endsWith("/business"));
      calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ success: true, data: init?.method === "PUT" ? {} : current }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { calls, client: createGambetaClient({ apiKey: "k", fetchImpl }) };
  }
  const source = { readConfig: async () => config, readWhatsappNumber: async () => "+54 9 11 3084-8283" };

  it("publishBusiness hace PUT parcial con lo que cambió y no repite si está al día", async () => {
    const site = fakeSite({ address: "vieja" });
    const first = await publishBusiness(site.client, source);
    assert.equal(first.status, "publicado");
    assert.ok(first.fields.includes("dirección") && first.fields.includes("horarios"));
    const put = site.calls.find((c) => c.method === "PUT")!;
    assert.equal((put.body as { address: string }).address, NEW_ADDRESS);

    const upToDate = fakeSite({ ...(put.body as object) });
    const second = await publishBusiness(upToDate.client, source);
    assert.equal(second.status, "sin_cambios");
    assert.ok(!upToDate.calls.some((c) => c.method === "PUT"));
    assert.equal(businessLine(second), null);
  });

  it("un fallo de lectura de número no impide publicar; un error del sitio queda en el resultado", async () => {
    const site = fakeSite({});
    const out = await publishBusiness(site.client, { ...source, readWhatsappNumber: async () => { throw new Error("meta caída"); } });
    assert.equal(out.status, "publicado");
    assert.ok(!("whatsapp_link_number" in (site.calls.find((c) => c.method === "PUT")!.body as object)));

    const failing = createGambetaClient({ apiKey: "k", fetchImpl: (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch });
    const bad = await publishBusiness(failing, source);
    assert.equal(bad.status, "error");
    assert.match(businessLine(bad)!, /^Datos del local:/);
    assert.equal((await previewBusiness(fakeSite({}).client, source)).status, "publicado");
  });
});
