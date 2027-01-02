import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs } from "./helpers";

type State = { kind: string; salon?: boolean; delivery?: boolean };

// El modo demo no tiene datos del sitio: la ruta de canales se simula (sin red ni escrituras).
test.describe("Catálogo → Productos: Salón y Delivery", () => {
  test("se prende Delivery, se agrega uno que falta y la dirección vieja redirige", async ({ browser }) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { page } = await loginAs(browser, "admin");
    const { products } = (await (await page.request.get("/api/products")).json()) as { products: Array<{ id: string; name: string }> };
    const [listed, missing] = products.filter((p) => /hamburguesa/i.test(p.name));
    const states: Record<string, State> = Object.fromEntries(products.map((p) => [p.id, { kind: "product", salon: true, delivery: false }]));
    states[missing!.id] = { kind: "missing" };
    const created: unknown[] = [];
    await page.route("**/api/admin/sitio/canales", async (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { available: true, states, sections: [{ id: "s1", name: "Pizzas", channel: "ambos" }, { id: "s2", name: "Solo salón", channel: "salon" }] } });
      const body = route.request().postDataJSON() as { ids: string[]; channel: "salon" | "delivery"; on: boolean };
      const next = Object.fromEntries(body.ids.map((id) => [id, { ...states[id], [body.channel]: body.on }]));
      return route.fulfill({ json: { success: true, states: next, errors: [], skipped: 0 } });
    });
    await page.route("**/api/admin/sitio/create-product", (route) => {
      created.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    });

    for (const [width, height] of [[1366, 768], [390, 800]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/admin/catalogo-sitio", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page).toHaveURL(/\/admin\/productos$/);
      const delivery = page.getByRole("switch", { name: `Delivery: ${listed!.name}` });
      await expect(delivery).toHaveAttribute("aria-checked", "false", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await delivery.click();
      await expect(delivery).toHaveAttribute("aria-checked", "true");
      await expect(page.getByText(`«${listed!.name}» ya se ve en Delivery`)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      if (process.env.CAPTURAS_DIR) await page.screenshot({ path: `${process.env.CAPTURAS_DIR}/productos-${width}.png` });

      await page.getByRole("button", { name: `Agregar al sitio: ${missing!.name}` }).click();
      const modal = page.getByRole("dialog");
      await expect(modal.getByRole("option", { name: "Solo salón" })).toHaveCount(0);
      await modal.getByRole("combobox").selectOption({ label: "Pizzas" });
      if (process.env.CAPTURAS_DIR) await page.screenshot({ path: `${process.env.CAPTURAS_DIR}/agregar-${width}.png` });
      await modal.getByRole("button", { name: "Agregar y publicar" }).click();
      await expect(page.getByRole("switch", { name: `Delivery: ${missing!.name}` })).toHaveAttribute("aria-checked", "true");
    }
    expect(created[0]).toEqual({ appProductId: missing!.id, siteCategoryId: "s1", channels: ["delivery"] });
  });
});
