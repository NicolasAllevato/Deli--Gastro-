import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

async function abrirTarjeta(page: Page) {
  await page.goto("/admin/promos", { timeout: COLD_ROUTE_TIMEOUT_MS });
  const lista = page.getByRole("list", { name: "Grupos del menú" });
  await expect(lista).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
  return lista;
}

async function guardar(page: Page): Promise<void> {
  const respuesta = page.waitForResponse((r) => r.url().endsWith("/api/config") && r.request().method() === "PATCH", { timeout: COLD_ROUTE_TIMEOUT_MS });
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  expect((await respuesta).status()).toBe(200);
}

async function gruposDelAdmin(page: Page): Promise<string[]> {
  const items = page.getByRole("list", { name: "Grupos del menú" }).getByRole("listitem");
  return items.evaluateAll((els) => els.map((el) => el.querySelector("[data-orden-label]")?.textContent?.trim() ?? ""));
}

async function pestanasDelPortal(page: Page): Promise<string[]> {
  const tabs = page.getByRole("tablist", { name: "Categorías del menú" }).getByRole("tab");
  await expect(tabs.first()).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
  return (await tabs.allTextContents()).map((t) => t.trim()).filter((t) => t !== "Todo");
}

// Solo lo visible: mientras la página llega por streaming hay una copia oculta del menú en el DOM.
async function titulosDelPortal(page: Page): Promise<string[]> {
  return (await page.locator("section[aria-labelledby='menu-title'] h4").filter({ visible: true }).allTextContents()).map((t) => t.replace(/\d+$/, "").trim());
}

async function portalMuestra(page: Page, orden: string[]): Promise<void> {
  await expect.poll(async () => {
    await page.reload();
    return pestanasDelPortal(page);
  }, { timeout: COLD_ROUTE_TIMEOUT_MS }).toEqual(orden);
  await expect.poll(() => titulosDelPortal(page)).toEqual(orden);
}

test.describe("orden del menú del portal", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("el admin mueve un grupo, el portal lo muestra en lista y pestañas y se vuelve al original", async ({ browser }) => {
    test.setTimeout(8 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    const cliente = await loginAs(browser, "cliente");
    try {
      await abrirTarjeta(admin.page);
      const original = await gruposDelAdmin(admin.page);
      expect(original.length).toBeGreaterThanOrEqual(2);

      await cliente.page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
      expect(await pestanasDelPortal(cliente.page)).toEqual(original);

      await expect(admin.page.getByRole("button", { name: `Subir ${original[0]}` })).toBeDisabled();
      const bajar = admin.page.getByRole("button", { name: `Bajar ${original[0]}` });
      await bajar.click();
      const esperado = [original[1]!, original[0]!, ...original.slice(2)];
      expect(await gruposDelAdmin(admin.page)).toEqual(esperado);
      await expect(admin.page.getByRole("status").filter({ hasText: "posición 2 de" })).toHaveCount(1);
      await expect(bajar).toBeFocused();
      await guardar(admin.page);

      await portalMuestra(cliente.page, esperado);

      await abrirTarjeta(admin.page);
      expect(await gruposDelAdmin(admin.page)).toEqual(esperado);
      await admin.page.getByRole("button", { name: "Volver al orden original" }).click();
      expect(await gruposDelAdmin(admin.page)).toEqual(original);
      await guardar(admin.page);

      await portalMuestra(cliente.page, original);
    } finally {
      await Promise.all([admin.context.close(), cliente.context.close()]);
    }
  });

  test("la tarjeta entra en un celular angosto", async ({ browser }, info) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    try {
      await admin.page.setViewportSize({ width: 320, height: 720 });
      const lista = await abrirTarjeta(admin.page);
      await lista.scrollIntoViewIfNeeded();
      const tarjeta = admin.page.getByRole("region", { name: "Orden del menú" });
      await tarjeta.scrollIntoViewIfNeeded();
      await admin.page.screenshot({ path: info.outputPath("orden-menu-320.png") });
      expect(await admin.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      await admin.page.setViewportSize({ width: 1280, height: 900 });
      await tarjeta.scrollIntoViewIfNeeded();
      await tarjeta.screenshot({ path: info.outputPath("orden-menu-escritorio.png") });
    } finally {
      await admin.context.close();
    }
  });
});
