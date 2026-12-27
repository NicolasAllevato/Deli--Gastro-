/** «Datos legales del local»: CUIT, validación de /api/config, permisos y publicación al sitio. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import "./helpers/alias.ts";

const { normalizeCuit } = await import("../src/lib/cuit.ts");
const { localConfigFields, legalInfoErrors, LEGAL_INFO_KEYS } = await import("../src/lib/local-config.ts");
const { businessPatchFrom, diffBusiness, businessFieldLabels, publishBusiness, SITE_BUSINESS_KEYS } = await import("../src/lib/gambeta/business.ts");
const { createGambetaClient } = await import("../src/lib/gambeta/client.ts");
const P = await import("../src/lib/auth/permissions.ts");

const CUIT = "20-12345678-6";
const config = {
  local_razon_social: " EJEMPLO S.R.L. ",
  local_cuit: "20123456786",
  local_domicilio_legal: "Calle Inventada 123",
  local_email_datos: "datos@ejemplo.test",
};
const published = { legal_name: "EJEMPLO S.R.L.", legal_cuit: CUIT, legal_address: "Calle Inventada 123", privacy_email: "datos@ejemplo.test" };
const emptyConfig = { local_razon_social: "", local_cuit: "", local_domicilio_legal: " ", local_email_datos: "" };
const nulls = { legal_name: null, legal_cuit: null, legal_address: null, privacy_email: null };
const newSite = { ...nulls };
const legalOf = (patch: object) => Object.fromEntries(Object.entries(patch).filter(([k]) => k in nulls));

describe("normalizeCuit", () => {
  it("acepta con o sin guiones y devuelve el formato con guiones", () => {
    for (const value of [CUIT, "20123456786", "  20-123456786 "]) assert.equal(normalizeCuit(value), CUIT, value);
  });
  it("rechaza verificador erróneo, largo incorrecto y otros caracteres", () => {
    for (const value of ["20-12345678-5", "2012345678", "201234567866", "20 12345678 6", "20-1234567a-6", ""]) assert.equal(normalizeCuit(value), null, value);
  });
});

describe("validación en /api/config", () => {
  const schema = z.object(localConfigFields).strict();
  it("guarda el CUIT con guiones y admite todo vacío", () => {
    assert.equal(schema.parse({ local_cuit: "20123456786" }).local_cuit, CUIT);
    assert.equal(schema.safeParse(emptyConfig).success, true);
  });
  it("rechaza CUIT y mail inválidos y textos largos", () => {
    for (const body of [{ local_cuit: "20-12345678-5" }, { local_email_datos: "no-es-mail" }, { local_razon_social: "x".repeat(121) }, { local_domicilio_legal: "x".repeat(161) }]) {
      assert.equal(schema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
  it("la pantalla marca solo los campos inválidos", () => {
    assert.deepEqual(legalInfoErrors({ ...config, local_cuit: CUIT }), {});
    assert.deepEqual(Object.keys(legalInfoErrors({ ...config, local_cuit: "1", local_email_datos: "x@" })), ["local_cuit", "local_email_datos"]);
  });
  it("mismos permisos que la dirección del local", () => {
    for (const staff_role of ["gerente", "cajero", "repartidor"]) {
      const access = P.staffAccessOf({ staff_role });
      for (const key of LEGAL_INFO_KEYS) assert.equal(P.canWriteConfigKeys(access, [key]), P.canWriteConfigKeys(access, ["local_direccion"]), `${staff_role} ${key}`);
    }
  });
});

describe("datos legales hacia el sitio", () => {
  it("las claves disparan la publicación", () => {
    for (const key of LEGAL_INFO_KEYS) assert.ok(SITE_BUSINESS_KEYS.has(key), key);
  });
  it("manda los valores con los nombres del sitio", () => assert.deepEqual(legalOf(businessPatchFrom(config)), published));
  it("vacío manda null y ausente no manda nada", () => {
    assert.deepEqual(legalOf(businessPatchFrom(emptyConfig)), nulls);
    assert.deepEqual(legalOf(businessPatchFrom({})), {});
  });
  it("vacío borra lo publicado", () => assert.deepEqual(legalOf(diffBusiness(businessPatchFrom(emptyConfig), published)), nulls));
  it("un sitio que todavía no tiene los campos no los recibe", () => {
    assert.deepEqual(legalOf(diffBusiness(businessPatchFrom(config), {})), {});
    assert.deepEqual(legalOf(diffBusiness(businessPatchFrom(emptyConfig), {})), {});
  });
  it("tienen etiqueta en palabras", () => {
    assert.deepEqual(businessFieldLabels(published), ["razón social", "CUIT", "domicilio legal", "mail de datos personales"]);
  });
  it("publica una vez y la segunda corrida no republica", async () => {
    let current: Record<string, unknown> = { ...newSite };
    const puts: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        puts.push(body);
        current = { ...current, ...body };
      }
      return new Response(JSON.stringify({ success: true, data: current }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const client = createGambetaClient({ apiKey: "lg_clave_de_prueba", fetchImpl });
    let stored: Record<string, unknown> = config;
    const source = { readConfig: async () => stored, readWhatsappNumber: async () => null };

    assert.equal((await publishBusiness(client, source)).status, "publicado");
    assert.deepEqual(legalOf(puts[0]), published);
    assert.equal((await publishBusiness(client, source)).status, "sin_cambios");
    stored = emptyConfig;
    assert.equal((await publishBusiness(client, source)).status, "publicado");
    assert.deepEqual(legalOf(puts[1]), nulls);
    assert.equal((await publishBusiness(client, source)).status, "sin_cambios");
    assert.equal(puts.length, 2);
  });
});
