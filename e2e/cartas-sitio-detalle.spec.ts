import { expect, test } from "@playwright/test";
import { buildCartas } from "../src/lib/gambeta/cartas";
import { COLD_ROUTE_TIMEOUT_MS, loginAs } from "./helpers";

// El modo demo no tiene datos del sitio: se simulan las lecturas del sitio con page.route (sin red ni escrituras).
const price = (variant_id: string | null, channel: string, amount: number | null) => ({ variant_id, channel, amount, active: true, currency: "ARS" });

const catalog = [
  {
    id: "c-pizzas", name: "Pizzas", subtitle: null, channel_visibility: "ambos", sort_order: 1, active: true,
    products: [
      {
        id: "muzza", name: "Muzzarella", active: true, sort_order: 1,
        variants: [{ id: "v-ent", label: "Entera", sort_order: 1 }, { id: "v-por", label: "Porción", sort_order: 2 }],
        prices: [price("v-ent", "ambos", 10000), price("v-por", "salon", 2000)],
      },
    ],
  },
  {
    id: "c-cafe", name: "Café", subtitle: null, channel_visibility: "ambos", sort_order: 2, active: true,
    products: [{ id: "jarrito", name: "Café jarrito cortado", active: true, sort_order: 1, variants: [], prices: [price(null, "ambos", 3000)] }],
  },
] as never;

const appProducts = [
  { id: "a-ent", name: "Muzza entera", priceCents: 1000000, isActive: true },
  { id: "a-por", name: "Muzza porción", priceCents: 200000, isActive: true },
  { id: "a-cafe", name: "Café jarrito cortado Fudo", priceCents: 300000, isActive: true },
];
const links = [
  { appProductId: "a-ent", kind: "product", siteId: "muzza", siteVariantId: "v-ent" },
  { appProductId: "a-por", kind: "product", siteId: "muzza", siteVariantId: "v-por" },
] as const;

const cartas = buildCartas({ catalog, promotions: [], links: [...links], appProducts });

const sitioState = {
  connection: { hasKey: true, ok: true },
  products: appProducts.map((p) => ({ id: p.id, name: p.name, categoryName: "Demo", price: p.priceCents / 100, hasPhoto: false })),
  links: links.map((l) => ({ ...l })),
  suggestions: [],
  site: {
    categories: [
      { id: "c-pizzas", name: "Pizzas", channel: "ambos", products: [{ id: "muzza", name: "Muzzarella", hasPhoto: false, variants: [{ id: "v-ent", label: "Entera" }, { id: "v-por", label: "Porción" }] }] },
      { id: "c-cafe", name: "Café", channel: "ambos", products: [{ id: "jarrito", name: "Café jarrito cortado", hasPhoto: false, variants: [] }] },
    ],
    promotions: [],
  },
};

test.describe("cartas del sitio: detalle de un renglón", () => {
  test("el renglón abre el modal y el vínculo lleva a la fila resaltada", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { page } = await loginAs(browser, "admin");
    const capturas = process.env.CAPTURAS_DIR;
    const shot = async (name: string) => {
      if (capturas) await page.screenshot({ path: `${capturas}/${name}-${page.viewportSize()?.width}.png` });
    };
    await page.route("**/api/admin/catalogo-sitio", (route) => route.fulfill({ json: { ok: true, cartas } }));
    await page.route(/\/api\/admin\/sitio$/, (route) => route.fulfill({ json: sitioState }));
    await page.route(/\/api\/admin\/sitio\/publish$/, (route) =>
      route.fulfill({ json: { hasKey: true, lines: [], warnings: [], opCount: 0, lastRun: null } }),
    );
    await page.route(/\/api\/admin\/sitio\/.+/, (route) => (route.request().url().endsWith("/publish") ? route.fallback() : route.fulfill({ status: 500, json: { error: "simulado" } })));

    for (const [ancho, alto] of [[1366, 768], [390, 800]] as const) {
      await page.setViewportSize({ width: ancho, height: alto });
      await page.goto("/admin/catalogo-sitio", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await page.getByRole("tab", { name: "Delivery" }).click();

      await expect(page.getByText("Sin precio acá")).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await page.getByRole("button", { name: "Ver detalle de Muzzarella, Porción" }).click();
      const modal = page.getByRole("dialog", { name: "Muzzarella" });
      await expect(modal).toBeVisible();
      await expect(modal.getByText("Sin precio en esta carta")).toBeVisible();
      await expect(modal.getByText("el sitio no ofrece esta variante", { exact: false })).toBeVisible();
      await shot("modal");

      await modal.getByRole("link", { name: "Corregir el vínculo con Fudo" }).click();
      await expect(page).toHaveURL(/\/admin\/sitio\?vincular=a-por/, { timeout: COLD_ROUTE_TIMEOUT_MS });
      const fila = page.locator("#vincular-a-por");
      await expect(fila).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(fila).toHaveClass(/ring-2/);
      await expect(fila.getByRole("combobox", { name: /Producto del sitio para Muzza porción/ })).toBeFocused();
      await shot("fila-resaltada");
    }

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/admin/catalogo-sitio");
    await page.getByRole("button", { name: "Ver detalle de Café jarrito cortado" }).click();
    await expect(page.getByRole("dialog").getByText("Vinculado en Fudo")).toHaveCount(0);
    await page.getByRole("dialog").getByRole("link", { name: "Vincular con un producto de Fudo" }).click();
    await expect(page.getByText("Elegí qué producto de Fudo corresponde a “Café jarrito cortado”")).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(page.getByRole("textbox", { name: "Buscar producto de la app para vincular" })).toHaveValue("Café jarrito cortado");
    void info;
  });
});
