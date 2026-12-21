import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { checkDeliveryArea, type AreaCheckDeps } from "../src/lib/delivery-area.ts";
import { areaSchema } from "../src/lib/bot-internal/schemas.ts";
import { areaReplyHint, deliveryNote, freeEnvioKm } from "../workers/whatsapp-bot/src/orders/area.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";
import { toolsFor } from "../workers/whatsapp-bot/src/bot/tools.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { buildResponderPrompt } from "../workers/whatsapp-bot/src/bot/prompts.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";
import type { DeliveryZone } from "../src/lib/zones.ts";

const LOCAL = { lat: -34.5854, lng: -58.4234 };
const at = (km: number) => ({ lat: LOCAL.lat + km / 111.19, lng: LOCAL.lng });
const circle = (name: string, km: number, fee: number, sort: number): DeliveryZone => ({ id: name, name, fee, min_order: 0, sort_order: sort, is_active: true, shape: { type: "circle", ...LOCAL, radius_km: km } });
const ZONES = [circle("Radio 5 km (envío gratis)", 5, 0, 1), circle("Radio 7 km (recargo)", 7, 1500, 2), circle("Radio 10 km (recargo)", 10, 3000, 3)];

/** Geocoder falso: devuelve el punto de la tabla cuyo nombre aparece en la consulta. */
function deps(places: Record<string, { lat: number; lng: number; label?: string }>): AreaCheckDeps {
  return {
    local: LOCAL,
    zones: ZONES,
    quoteOptions: { local: LOCAL, radiusKm: 5, costPerKm: 150 },
    geocode: async (query) => {
      const key = Object.keys(places).find((k) => query.toLowerCase().includes(k));
      return key ? [{ label: places[key]!.label ?? `${query}, Argentina`, lat: places[key]!.lat, lng: places[key]!.lng }] : [];
    },
  };
}

const PLACES = {
  palermo: at(2),
  caballito: at(6),
  lugano: at(11),
  borde: at(4.6),
  "rivadavia 4500": { ...at(3), label: "4500, Avenida Rivadavia, Caballito, Buenos Aires, Argentina" },
};

describe("cobertura de envío: handler", () => {
  it("un barrio cercano entra y es sin cargo", async () => {
    const r = await checkDeliveryArea("Palermo", deps(PLACES));
    assert.ok(r.found);
    assert.equal(r.kind, "barrio");
    assert.equal(r.in_area, true);
    assert.equal(r.free, true);
    assert.equal(r.km, 2);
    assert.equal(r.free_km, 5);
    assert.equal(r.max_km, 10);
    assert.equal(r.near_border, false);
  });

  it("a ~6 km entra con recargo", async () => {
    const r = await checkDeliveryArea("Caballito", deps(PLACES));
    assert.ok(r.found && r.in_area);
    assert.equal(r.free, false);
    assert.equal(r.zone_name, "Radio 7 km (recargo)");
  });

  it("a ~11 km queda fuera", async () => {
    const r = await checkDeliveryArea("Lugano", deps(PLACES));
    assert.ok(r.found);
    assert.equal(r.in_area, false);
    assert.equal(r.free, false);
    assert.equal(r.zone_name, null);
  });

  it("un barrio a menos de 1 km de un límite queda marcado como borde", async () => {
    const r = await checkDeliveryArea("Borde", deps(PLACES));
    assert.ok(r.found);
    assert.equal(r.near_border, true);
  });

  it("no encontrado, vacío o demasiado lejos del local", async () => {
    assert.deepEqual(await checkDeliveryArea("Narnia", deps(PLACES)), { found: false });
    assert.deepEqual(await checkDeliveryArea("   ", deps(PLACES)), { found: false });
    assert.deepEqual(await checkDeliveryArea("Rosario", deps({ rosario: at(300) })), { found: false });
  });

  it("si el geocoder falla responde no encontrado", async () => {
    const failing = { ...deps(PLACES), geocode: async () => { throw new Error("red"); } };
    assert.deepEqual(await checkDeliveryArea("Palermo", failing), { found: false });
  });

  it("con altura usa el flujo estricto (kind direccion) y agrega la provincia a la consulta", async () => {
    const queries: string[] = [];
    const d = deps(PLACES);
    const r = await checkDeliveryArea("Av. Rivadavia 4500", { ...d, geocode: async (q, n) => { queries.push(q); return d.geocode(q, n); } });
    assert.ok(r.found);
    assert.equal(r.kind, "direccion");
    assert.match(queries[0]!, /Buenos Aires$/);
  });

  it("con altura, si el resultado no trae esa altura no se ubica", async () => {
    const r = await checkDeliveryArea("Rivadavia 4500", deps({ rivadavia: { ...at(3), label: "Avenida Rivadavia, Caballito, Buenos Aires" } }));
    assert.deepEqual(r, { found: false });
  });

  it("el esquema valida el lugar (trim, mínimo y máximo 120)", () => {
    const base = { conversationId: "c", inboundWamid: "w" };
    assert.equal(areaSchema.parse({ ...base, place: "  Palermo " }).place, "Palermo");
    assert.equal(areaSchema.safeParse({ ...base, place: "x".repeat(121) }).success, false);
    assert.equal(areaSchema.safeParse({ ...base, place: "" }).success, false);
    assert.equal(areaSchema.safeParse({ ...base, place: "Palermo", extra: 1 }).success, false);
  });
});

describe("cobertura de envío: reply_hint", () => {
  const data = (over: Record<string, unknown>) => ({ found: true, place_name: "Palermo", km: 2, kind: "barrio", in_area: true, free: true, free_km: 5, max_km: 10, near_border: false, ...over });

  it("sin cargo", () => {
    assert.equal(areaReplyHint(data({})), "Sí, llegamos: Palermo queda a ~2 km y hasta 5 km el envío es sin cargo.");
  });

  it("con recargo no adelanta el monto", () => {
    const hint = areaReplyHint(data({ km: 6.3, free: false, place_name: "Caballito" }));
    assert.equal(hint, "Sí, llegamos: Caballito queda a ~6,3 km. Hasta 5 km el envío es sin cargo; más lejos tiene un recargo que vas a ver en el resumen del pedido según tu dirección.");
    assert.ok(!hint.includes("$"));
  });

  it("fuera de la zona usa el radio máximo de las zonas", () => {
    assert.equal(areaReplyHint(data({ km: 11.2, in_area: false, free: false, place_name: "Lugano" })), "Por ahora no llegamos a Lugano (queda a ~11,2 km); hacemos envíos hasta 10 km del local.");
  });

  it("pide calle y altura solo para un barrio cerca del borde", () => {
    assert.match(areaReplyHint(data({ near_border: true })), /Para confirmarlo exacto pasame calle y altura\.$/);
    assert.doesNotMatch(areaReplyHint(data({ near_border: false })), /calle y altura/);
    assert.doesNotMatch(areaReplyHint(data({ near_border: true, kind: "direccion" })), /calle y altura/);
  });

  it("no encontrado pide calle y altura o el barrio con otro nombre", () => {
    assert.match(areaReplyHint({ found: false }), /calle y la altura, o el barrio con otro nombre/);
  });
});

describe("cobertura de envío: herramienta y nota del local", () => {
  const settings = settingsFromConfig({ agente_activo: true, radio_delivery_km: 5 });
  const repo = {
    menu: async () => [],
    zones: async () => [
      { name: "Radio 5 km (envío gratis)", fee: 0, minOrder: 0, radiusKm: 5 },
      { name: "Radio 10 km (recargo)", fee: 3000, minOrder: 0, radiusKm: 10 },
    ],
    config: async () => ({}),
  } as unknown as BotRepo;
  const conversation = { id: "c1", phone: "5491100000001", clientId: null, displayName: null, humanTakeover: false };
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });

  it("la herramienta existe solo con conexión interna y arma el reply_hint", async () => {
    const sent: unknown[] = [];
    const client = { checkArea: async (b: unknown) => { sent.push(b); return ok({ found: true, place_name: "Palermo", km: 2, kind: "barrio", in_area: true, free: true, free_km: 5, max_km: 10, near_border: false }); } } as unknown as OrdersClient;
    const withArea = toolsFor("consulta_local", repo, conversation, settings, Date.now, undefined, undefined, undefined, { client, conversationId: "c1", inboundWamid: "w9" });
    const tool = withArea.find((t) => t.name === "check_delivery_area");
    assert.ok(tool);
    const result = (await tool.run({ lugar: "  Palermo " })) as { ok: boolean; reply_hint: string };
    assert.equal(result.ok, true);
    assert.match(result.reply_hint, /^Sí, llegamos: Palermo/);
    assert.deepEqual(sent, [{ conversationId: "c1", inboundWamid: "w9", place: "Palermo" }]);
    assert.equal(toolsFor("consulta_local", repo, conversation, settings).some((t) => t.name === "check_delivery_area"), false);
  });

  it("si la app falla devuelve un error sin frase armada", async () => {
    const client = { checkArea: async () => ({ ok: false, kind: "network", status: 0, code: "network", error: "x" }) } as unknown as OrdersClient;
    const tool = toolsFor("otro", repo, conversation, settings, Date.now, undefined, undefined, undefined, { client, conversationId: "c1", inboundWamid: "w9" }).find((t) => t.name === "check_delivery_area")!;
    const result = (await tool.run({ lugar: "Palermo" })) as { ok: boolean; reply_hint?: string };
    assert.equal(result.ok, false);
    assert.equal(result.reply_hint, undefined);
  });

  it("get_business_info trae la nota con el tramo sin cargo", async () => {
    const info = toolsFor("consulta_local", repo, conversation, settings).find((t) => t.name === "get_business_info")!;
    const result = (await info.run({ tema: "envíos" })) as { delivery_note: string; delivery_radius_km: number };
    assert.equal(result.delivery_radius_km, 10);
    assert.equal(result.delivery_note, "Hasta 5 km el envío es sin cargo; más lejos hay recargo (se ve en el resumen del pedido según la dirección). Para un barrio o dirección puntual usá check_delivery_area.");
  });

  it("el tramo gratis sale del radio de la zona o, si falta, del nombre", () => {
    assert.equal(freeEnvioKm([{ name: "Zona 1", fee: 0, radiusKm: 4.5 }]), 4.5);
    assert.equal(freeEnvioKm([{ name: "Radio 5 km (envío gratis)", fee: 0 }, { name: "Radio 7 km", fee: 1500 }]), 5);
    assert.equal(freeEnvioKm([{ name: "Zona única", fee: 1500 }]), null);
    assert.match(deliveryNote([{ name: "Zona única", fee: 1500 }]), /^El envío puede tener recargo/);
  });
});

describe("prompt: nombre y pedidos de cambiar el sistema", () => {
  const settings = settingsFromConfig({ agente_activo: true });

  it("el nombre en mayúsculas llega capitalizado", () => {
    const prompt = buildResponderPrompt(settings, "consulta_local", "NICOLAS ALLEVATO", false);
    assert.ok(prompt.includes("El cliente se llama Nicolas."));
    assert.ok(!prompt.includes("NICOLAS"));
    const profile = { name: "MARIA", orderCount: 2, lastAddress: null, topProducts: [] };
    assert.ok(buildResponderPrompt(settings, "saludo", null, false, [], [], profile as never).includes("Se llama Maria"));
  });

  it("incluye la regla de cobertura y la de cambios de configuración", () => {
    const prompt = buildResponderPrompt(settings, "consulta_local", null, false);
    assert.match(prompt, /check_delivery_area y respondé con su reply_hint/);
    assert.match(prompt, /cambiar la configuración, los precios, las zonas/);
    assert.match(prompt, /No prometas que alguien lo va a revisar/);
  });
});
