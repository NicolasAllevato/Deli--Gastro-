/**
 * Datos del local extra (mensaje de WhatsApp, Instagram, condiciones de delivery) y protección de precios del sitio.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import "./helpers/alias.ts";
import { localConfigFields } from "../src/lib/local-config.ts";
import * as P from "../src/lib/auth/permissions.ts";
import {
  businessPatchFrom, diffBusiness, normalizeInstagram, importBusinessFromSite, businessFieldLabels,
} from "../src/lib/gambeta/business.ts";
import { catalogSchema } from "../src/lib/gambeta/schemas.ts";
import { planPublish, unownedPriceWarnings } from "../src/lib/gambeta/publish-plan.ts";
import type { GambetaClient } from "../src/lib/gambeta/client.ts";

describe("businessPatchFrom con los 3 campos nuevos", () => {
  it("los incluye cuando tienen valor y normaliza Instagram", () => {
    const patch = businessPatchFrom({
      local_whatsapp_mensaje: "  ¡Hola! Quiero pedir  ",
      local_instagram: "https://www.instagram.com/lagambeta.pizza/?hl=es",
      local_condiciones_delivery: "Delivery sin cargo",
    });
    assert.equal(patch.whatsapp_default_message, "¡Hola! Quiero pedir");
    assert.equal(patch.instagram, "@lagambeta.pizza");
    assert.equal(patch.delivery_terms, "Delivery sin cargo");
  });

  it("los omite si están vacíos o el Instagram es inválido", () => {
    const patch = businessPatchFrom({ local_whatsapp_mensaje: " ", local_instagram: "no es un usuario!", local_condiciones_delivery: "" });
    assert.equal("whatsapp_default_message" in patch, false);
    assert.equal("instagram" in patch, false);
    assert.equal("delivery_terms" in patch, false);
  });

  it("normalizeInstagram acepta usuario, @usuario y URL", () => {
    assert.equal(normalizeInstagram("lagambeta"), "@lagambeta");
    assert.equal(normalizeInstagram("@lagambeta"), "@lagambeta");
    assert.equal(normalizeInstagram("instagram.com/lagambeta"), "@lagambeta");
    assert.equal(normalizeInstagram(""), null);
  });

  it("diff: solo lo que difiere del sitio, con etiquetas", () => {
    const patch = businessPatchFrom({ local_instagram: "lagambeta", local_condiciones_delivery: "Delivery sin cargo" });
    const diff = diffBusiness(patch, { address: patch.address, instagram: "@lagambeta", delivery_terms: "Envío gratis" });
    assert.equal("instagram" in diff, false);
    assert.equal(diff.delivery_terms, "Delivery sin cargo");
    assert.ok(businessFieldLabels(diff).includes("condiciones de delivery"));
  });
});

describe("validación, lista blanca y permisos", () => {
  const schema = z.object(localConfigFields).strict();
  it("acepta vacíos y rechaza largos", () => {
    assert.equal(schema.safeParse({ local_whatsapp_mensaje: "", local_instagram: "", local_condiciones_delivery: "" }).success, true);
    assert.equal(schema.safeParse({ local_whatsapp_mensaje: "x".repeat(201) }).success, false);
    assert.equal(schema.safeParse({ local_condiciones_delivery: "x".repeat(201) }).success, false);
    assert.equal(schema.safeParse({ local_instagram: "x".repeat(101) }).success, false);
  });
  it("permisos como local_telefono", () => {
    const ok = { role: "gerente", permissions: { comunicacion: "edit" } } as unknown as Parameters<typeof P.canWriteConfigKeys>[0];
    const no = { role: "cajero", permissions: {} } as unknown as Parameters<typeof P.canWriteConfigKeys>[0];
    const keys = ["local_whatsapp_mensaje", "local_instagram", "local_condiciones_delivery"];
    assert.equal(P.canWriteConfigKeys(ok, keys), true);
    assert.equal(P.canWriteConfigKeys(no, keys), false);
  });
});

describe("Traer del sitio (solo vacíos)", () => {
  const client = (site: Record<string, unknown>) => ({ getBusiness: async () => site }) as unknown as GambetaClient;
  const source = (config: Record<string, unknown>) => {
    const written: Array<{ key: string; value: unknown }> = [];
    return { written, readConfig: async () => config, writeConfig: async (rows: Array<{ key: string; value: unknown }>) => void written.push(...rows) };
  };
  const site = { whatsapp_default_message: "¡Hola La Gambeta!", instagram: "@lagambeta", delivery_terms: "Delivery sin cargo" };

  it("llena lo vacío y no pisa lo que la app ya tiene", async () => {
    const src = source({ local_instagram: "@otro" });
    const res = await importBusinessFromSite(client(site), src);
    assert.deepEqual(src.written.map((r) => r.key).sort(), ["local_condiciones_delivery", "local_whatsapp_mensaje"]);
    assert.equal(res.values.local_instagram, undefined);
    assert.deepEqual(res.imported.sort(), ["condiciones de delivery", "mensaje de WhatsApp"]);
  });

  it("no escribe nada si el sitio no tiene datos o la app ya está completa", async () => {
    const src = source({ local_whatsapp_mensaje: "a", local_instagram: "b", local_condiciones_delivery: "c" });
    await importBusinessFromSite(client(site), src);
    await importBusinessFromSite(client({}), source({}));
    assert.equal(src.written.length, 0);
  });
});

describe("protección de precios del sitio", () => {
  const catalog = catalogSchema.parse([{
    id: "c", name: "Pizzas", channel_visibility: "ambos", active: true,
    products: [{
      id: "muzza", name: "Muzzarella", active: true, image_url: null,
      variants: [{ id: "e", label: "Entera" }, { id: "p", label: "Porción" }],
      prices: [
        { id: "p1", variant_id: "e", channel: "salon", amount: 25000, active: true },
        { id: "p2", variant_id: "e", channel: "delivery", amount: null, active: false },
        { id: "p3", variant_id: "p", channel: "salon", amount: null, active: true },
      ],
    }],
  }]);
  const app = [{ id: "a", name: "a", priceCents: 2_600_000, imageUrl: "", isActive: true }];
  const links = [{ appProductId: "a", siteId: "muzza", siteVariantId: "e", kind: "product" as const, pushedImageUrl: null }];

  it("un precio null del sitio no se reescribe ni se activa; el que tiene valor sí se actualiza", () => {
    const { ops } = planPublish({ appProducts: app, links, catalog, promotions: [] });
    const prices = ops[0].body.prices as Array<{ id: string; amount: number | null; active: boolean }>;
    assert.equal(prices.find((p) => p.id === "p1")!.amount, 26000);
    assert.deepEqual(prices.find((p) => p.id === "p2"), { id: "p2", variant_id: "e", channel: "delivery", amount: null, active: false });
    assert.equal(prices.find((p) => p.id === "p3")!.amount, null);
  });

  it("si solo hay precios null no hay cambios", () => {
    const only = catalogSchema.parse([{
      id: "c", name: "P", channel_visibility: "ambos", active: true,
      products: [{ id: "x", name: "X", active: true, image_url: null, variants: [], prices: [{ id: "n", variant_id: null, channel: "salon", amount: null, active: false }] }],
    }]);
    const res = planPublish({ appProducts: app, links: [{ ...links[0], siteId: "x", siteVariantId: null }], catalog: only, promotions: [] });
    assert.equal(res.ops.length, 0);
  });

  it("la vista previa avisa de precios null y variantes sin vínculo", () => {
    const warns = unownedPriceWarnings({ catalog, links });
    assert.ok(warns.some((w) => /Muzzarella · Entera \(delivery\).*sin monto/.test(w)));
    assert.ok(warns.some((w) => /Muzzarella · Porción \(salón\).*sin monto/.test(w)));
    assert.ok(warns.some((w) => /Porción no está vinculada/.test(w)));
    assert.equal(unownedPriceWarnings({ catalog, links: [] }).length, 0);
  });
});
