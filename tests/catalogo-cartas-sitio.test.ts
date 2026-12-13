import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const C = await import("../src/lib/gambeta/cartas.ts");
const { createSiteCache } = await import("../src/lib/gambeta/site-cache.ts");
const { listAppProductsForCartas } = await import("../src/lib/data/catalogo-sitio.ts");
const P = await import("../src/lib/auth/permissions.ts");
const { staffAccessDenial } = await import("../src/lib/auth/staff-guard.ts");
const { visibleNavSections } = await import("../src/app/admin/_nav.ts");

type Cat = Parameters<typeof C.buildCartas>[0]["catalog"][number];

const price = (variant_id: string | null, channel: string, amount: number | null, active = true) =>
  ({ variant_id, channel, amount, active, currency: "ARS" });

const catalog = [
  {
    id: "c-pizzas", name: "Pizzas", subtitle: "Al molde", channel_visibility: "ambos", sort_order: 1, active: true,
    products: [
      {
        id: "muzza", name: "Muzzarella", active: true, sort_order: 1,
        variants: [{ id: "v-ent", label: "Entera", sort_order: 1 }, { id: "v-por", label: "Porción", sort_order: 2 }],
        prices: [
          price("v-ent", "salon", 10000), price("v-ent", "delivery", 11000),
          price("v-por", "ambos", 2000),
        ],
      },
      { id: "fuga", name: "Fugazzeta", active: true, sort_order: 2, variants: [], prices: [price(null, "ambos", 9000)] },
      { id: "oculta", name: "Oculta", active: false, sort_order: 3, variants: [], prices: [price(null, "ambos", 1)] },
    ],
  },
  {
    id: "c-mesa", name: "Solo mesa", subtitle: null, channel_visibility: "salon", sort_order: 2, active: true,
    products: [{ id: "flan", name: "Flan", active: true, sort_order: 1, variants: [], prices: [price(null, "salon", 3000)] }],
  },
  {
    id: "c-envio", name: "Solo envío", subtitle: null, channel_visibility: "delivery", sort_order: 0, active: true,
    products: [{ id: "combo", name: "Combo", active: true, sort_order: 1, variants: [], prices: [price(null, "delivery", 15000), price(null, "salon", 99, false)] }],
  },
] as unknown as Cat[];

const promotions = [
  { id: "p1", name: "Bombazo", price: 20000, channel: "delivery", active: true, sort_order: 1, items: [] },
  { id: "p2", name: "Vieja", price: 5, channel: "ambos", active: false, items: [] },
] as unknown as Parameters<typeof C.buildCartas>[0]["promotions"];

const apps = [
  { id: "a-muzza-e", name: "Muzza entera", priceCents: 1000000, isActive: true },
  { id: "a-muzza-p", name: "Muzza porción", priceCents: 200000, isActive: true },
  { id: "a-fuga", name: "Fugazzeta Fudo", priceCents: 900000, isActive: false },
  { id: "a-combo", name: "Combo Fudo", priceCents: 1500000, isActive: true },
  { id: "a-promo", name: "Bombazo Fudo", priceCents: 2000000, isActive: true },
];

const links = [
  { appProductId: "a-muzza-e", kind: "product", siteId: "muzza", siteVariantId: "v-ent" },
  { appProductId: "a-muzza-p", kind: "product", siteId: "muzza", siteVariantId: "v-por" },
  { appProductId: "a-fuga", kind: "product", siteId: "fuga", siteVariantId: null },
  { appProductId: "a-combo", kind: "product", siteId: "combo", siteVariantId: null },
  { appProductId: "a-promo", kind: "promotion", siteId: "p1", siteVariantId: null },
  { appProductId: "no-existe", kind: "product", siteId: "flan", siteVariantId: null },
] as const;

const build = () => C.buildCartas({ catalog, promotions, links: [...links], appProducts: apps });
const names = (carta: ReturnType<typeof build>["salon"]) => carta.groups.flatMap((g) => g.items.map((i) => i.name));

describe("cartas del sitio: armado por canal", () => {
  it("salón y delivery según la visibilidad de la categoría (orden del sitio)", () => {
    const { salon, delivery } = build();
    assert.deepEqual(salon.groups.map((g) => g.name), ["Pizzas", "Solo mesa"]);
    assert.deepEqual(delivery.groups.map((g) => g.name), ["Solo envío", "Pizzas"]);
    assert.deepEqual(names(salon), ["Muzzarella", "Fugazzeta", "Flan"]);
    assert.deepEqual(names(delivery), ["Combo", "Muzzarella", "Fugazzeta"]);
  });

  it("usa el precio del canal y cae a «ambos»; ignora precios inactivos", () => {
    const { salon, delivery } = build();
    const muzzaSalon = salon.groups[0].items[0];
    const muzzaDelivery = delivery.groups[1].items[0];
    assert.deepEqual(muzzaSalon.rows.map((r) => [r.label, r.sitePrice]), [["Entera", 10000], ["Porción", 2000]]);
    assert.deepEqual(muzzaDelivery.rows.map((r) => [r.label, r.sitePrice]), [["Entera", 11000], ["Porción", 2000]]);
    assert.equal(delivery.groups[0].items[0].rows[0].sitePrice, 15000);
  });

  it("producto sin variantes = un solo renglón sin etiqueta; no muestra los ocultos y los cuenta", () => {
    const { salon } = build();
    const fuga = salon.groups[0].items[1];
    assert.equal(fuga.rows.length, 1);
    assert.equal(fuga.rows[0].label, null);
    assert.equal(salon.summary.hidden, 1);
  });

  it("un precio sin variante en un producto con variantes aparece aparte", () => {
    const withLoose = [{ ...catalog[0], products: [{ ...catalog[0].products[0], prices: [...catalog[0].products[0].prices, price(null, "ambos", 500)] }] }] as unknown as Cat[];
    const out = C.buildCartas({ catalog: withLoose, promotions: [], links: [], appProducts: [] });
    assert.deepEqual(out.salon.groups[0].items[0].rows.map((r) => r.label), ["Entera", "Porción", "Sin variante"]);
  });

  it("promos: solo las activas, con su canal", () => {
    const { promos } = build();
    assert.deepEqual(names(promos), ["Bombazo"]);
    assert.equal(promos.groups[0].items[0].channelLabel, "Delivery");
    assert.equal(promos.summary.hidden, 1);
    assert.equal(promos.summary.linked, 1);
  });
});

describe("cartas del sitio: estados", () => {
  const rowOf = (c: ReturnType<typeof build>["salon"], product: string, label: string | null = null) =>
    c.groups.flatMap((g) => g.items).find((i) => i.name === product)!.rows.find((r) => r.label === label)!;

  it("vinculado al día / precio distinto / sin vincular / inactivo", () => {
    const { salon, delivery } = build();
    const entSalon = rowOf(salon, "Muzzarella", "Entera");
    assert.equal(entSalon.state, "linked");
    assert.equal(entSalon.fudoName, "Muzza entera");
    assert.equal(entSalon.fudoPrice, 10000);
    assert.equal(rowOf(delivery, "Muzzarella", "Entera").state, "different", "11000 en delivery vs 10000 en Fudo");
    assert.equal(rowOf(salon, "Fugazzeta").state, "inactive");
    assert.equal(rowOf(salon, "Flan").state, "unlinked", "vínculo a un producto de la app que ya no existe = sin vincular");
    assert.equal(rowOf(delivery, "Combo").state, "linked");
  });

  it("sin precio en el sitio con vínculo activo = «no_price» (no es una diferencia)", () => {
    assert.equal(C.judge(null, apps[0]).state, "no_price");
    assert.equal(C.judge(null, { ...apps[0], isActive: false }).state, "inactive");
    assert.equal(C.judge(null, null).state, "unlinked");
    assert.equal(C.judge(5, apps[0]).state, "different");
    assert.equal(C.judge(10000, null).state, "unlinked");
    assert.equal(C.judge(10000, { ...apps[0], priceCents: 1000000, isActive: false }).state, "inactive");
  });

  it("varios productos a la misma variante: gana el activo", () => {
    const out = C.buildCartas({
      catalog, promotions: [], appProducts: apps,
      links: [
        { appProductId: "a-fuga", kind: "product", siteId: "fuga", siteVariantId: null },
        { appProductId: "a-combo", kind: "product", siteId: "fuga", siteVariantId: null },
      ],
    });
    assert.equal(out.salon.groups[0].items[1].rows[0].fudoName, "Combo Fudo");
  });

  it("peor estado del producto: different > inactive > unlinked > no_price > linked", () => {
    const loose = [{ ...catalog[0], products: [{ ...catalog[0].products[0], prices: [price("v-ent", "ambos", 10000)] }] }] as unknown as Cat[];
    const out = C.buildCartas({ catalog: loose, promotions: [], links: [...links], appProducts: apps });
    const muzza = out.salon.groups[0].items[0];
    assert.deepEqual(muzza.rows.map((r) => r.state), ["linked", "no_price"], "la Porción sin precio en la carta");
    assert.equal(muzza.state, "no_price");
    assert.equal(out.salon.summary.no_price, 1);
    assert.equal(out.salon.summary.different, 0);
  });

  it("varios activos con precios distintos en la misma variante = conflicto con todos los vinculados", () => {
    const out = C.buildCartas({
      catalog, promotions: [], appProducts: [...apps, { id: "a-otro", name: "Otro", priceCents: 500000, isActive: true }],
      links: [
        { appProductId: "a-combo", kind: "product", siteId: "fuga", siteVariantId: null },
        { appProductId: "a-otro", kind: "product", siteId: "fuga", siteVariantId: null },
        { appProductId: "a-fuga", kind: "product", siteId: "fuga", siteVariantId: null },
      ],
    });
    const row = out.salon.groups[0].items[1].rows[0];
    assert.equal(row.conflict, true);
    assert.deepEqual(row.linkedProducts.map((l) => l.id), ["a-combo", "a-otro", "a-fuga"], "el elegido primero");
    assert.deepEqual(C.filterCarta(out.salon, "", "conflict").flatMap((g) => g.items.map((i) => i.name)), ["Fugazzeta"]);
  });

  it("sin conflicto si los activos tienen el mismo precio o solo uno está activo", () => {
    const mk = (extra: { id: string; priceCents: number; isActive: boolean }) =>
      C.buildCartas({
        catalog, promotions: [], appProducts: [...apps, { name: "X", ...extra }],
        links: [
          { appProductId: "a-combo", kind: "product", siteId: "fuga", siteVariantId: null },
          { appProductId: extra.id, kind: "product", siteId: "fuga", siteVariantId: null },
        ],
      }).salon.groups[0].items[1].rows[0];
    assert.equal(mk({ id: "x1", priceCents: 1500000, isActive: true }).conflict, false);
    assert.equal(mk({ id: "x2", priceCents: 1, isActive: false }).conflict, false);
  });

  it("cada renglón trae la variante y los vinculados para armar los enlaces", () => {
    const { salon } = build();
    const ent = salon.groups[0].items[0].rows[0];
    assert.equal(ent.variantId, "v-ent");
    assert.deepEqual(ent.linkedProducts, [{ id: "a-muzza-e", name: "Muzza entera", price: 10000, isActive: true }]);
    assert.equal(ent.conflict, false);
    assert.deepEqual(salon.groups[1].items[0].rows[0].linkedProducts, []);
  });

  it("resumen: cuenta productos y renglones por estado", () => {
    const { salon } = build();
    assert.deepEqual({ ...salon.summary }, { products: 3, rows: 4, linked: 2, different: 0, unlinked: 1, inactive: 1, no_price: 0, hidden: 1 });
  });
});

describe("cartas del sitio: búsqueda y filtro", () => {
  it("por texto (producto, variante, categoría, nombre en Fudo)", () => {
    const { salon } = build();
    assert.deepEqual(C.filterCarta(salon, "porci", "all").flatMap((g) => g.items.map((i) => i.name)), ["Muzzarella"]);
    assert.deepEqual(C.filterCarta(salon, "solo mesa", "all").flatMap((g) => g.items.map((i) => i.name)), ["Flan"]);
    assert.deepEqual(C.filterCarta(salon, "fugazzeta fudo", "all").flatMap((g) => g.items.map((i) => i.name)), ["Fugazzeta"]);
  });

  it("por estado", () => {
    const { salon } = build();
    assert.deepEqual(C.filterCarta(salon, "", "unlinked").flatMap((g) => g.items.map((i) => i.name)), ["Flan"]);
    assert.deepEqual(C.filterCarta(salon, "", "inactive").flatMap((g) => g.items.map((i) => i.name)), ["Fugazzeta"]);
    assert.equal(C.filterCarta(salon, "zzz", "all").length, 0);
    assert.equal(C.filterCarta(salon, "", "no_price").length, 0);
  });
});

describe("caché de la lectura del sitio", () => {
  it("reutiliza dentro del TTL, recarga después y no guarda errores", async () => {
    let t = 0;
    let calls = 0;
    const cache = createSiteCache<number>(60_000, () => t);
    const load = async () => ++calls;
    assert.equal(await cache.get(load), 1);
    t = 59_000;
    assert.equal(await cache.get(load), 1);
    t = 61_000;
    assert.equal(await cache.get(load), 2);
    t = 200_000;
    await assert.rejects(cache.get(async () => { throw new Error("caído"); }));
    assert.equal(await cache.get(load), 3, "tras un error vuelve a leer");
  });

  it("lecturas simultáneas comparten el pedido", async () => {
    let calls = 0;
    const cache = createSiteCache<number>(1000, () => 0);
    const load = async () => { calls++; return 7; };
    assert.deepEqual(await Promise.all([cache.get(load), cache.get(load)]), [7, 7]);
    assert.equal(calls, 1);
  });
});

describe("productos de la app para las cartas", () => {
  it("trae todos (también inactivos) con precio en centavos", async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO products (id, name, price_cents, is_active, created_at) VALUES ('p1','Uno',1500,1,?),('p2','Dos',2500,0,?)").bind(now, now).run();
    const rows = await listAppProductsForCartas(db, systemActor("test"));
    assert.deepEqual(rows, [
      { id: "p2", name: "Dos", priceCents: 2500, isActive: false },
      { id: "p1", name: "Uno", priceCents: 1500, isActive: true },
    ]);
  });
});

describe("cartas del sitio: permisos", () => {
  const gerente = P.staffAccessOf({ staff_role: "gerente" });
  const cajero = P.staffAccessOf({ staff_role: "cajero" });
  const sinCatalogo = P.staffAccessOf({ staff_role: "cajero", permissions: JSON.stringify({ catalogo: "none" }) });
  const req = (path: string, method = "GET") => ({ url: `https://x.test${path}`, method });

  it("la página y la ruta pertenecen a la sección catalogo", () => {
    assert.equal(P.sectionForPath("/admin/catalogo-sitio"), "catalogo");
    assert.equal(P.sectionForApi("/api/admin/catalogo-sitio"), "catalogo");
    assert.deepEqual([...(P.tabsForApi("/api/admin/catalogo-sitio") ?? [])], ["catalogo.cartas_sitio"]);
  });

  it("con «ver» alcanza para leer; sin catalogo, no", () => {
    assert.equal(staffAccessDenial({ staff_role: "cajero" }, req("/api/admin/catalogo-sitio")), null);
    assert.equal(staffAccessDenial({ staff_role: "gerente" }, req("/api/admin/catalogo-sitio")), null);
    assert.ok(staffAccessDenial({ staff_role: "cajero", permissions: JSON.stringify({ catalogo: "none" }) }, req("/api/admin/catalogo-sitio")));
    assert.equal(P.canAccessPath(cajero, "/admin/catalogo-sitio"), true);
    assert.equal(P.canAccessPath(sinCatalogo, "/admin/catalogo-sitio"), false);
  });

  it("la configuración y sincronización siguen siendo solo del dueño", () => {
    assert.equal(P.canAccessPath(gerente, "/admin/sitio"), false);
    assert.equal(P.canAccessPath(gerente, "/api/admin/sitio"), false);
    assert.equal(P.canAccessPath(cajero, "/api/admin/sitio/publish", "POST"), false);
  });

  it("la pestaña aparece en Catálogo para quien ve el catálogo", () => {
    const tabs = (a: ReturnType<typeof P.staffAccessOf>) => visibleNavSections(a).flatMap((s) => s.tabs.map((t) => t.href));
    assert.ok(tabs(cajero).includes("/admin/catalogo-sitio"));
    assert.ok(!tabs(sinCatalogo).includes("/admin/catalogo-sitio"));
  });
});
