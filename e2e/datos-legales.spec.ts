import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe("datos legales del local", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("un CUIT inválido no se guarda; uno válido queda con guiones y se puede vaciar", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await loginAs(browser, "admin");
    const cuit = page.getByLabel("CUIT", { exact: true });
    const guardar = page.getByRole("button", { name: "Guardar cambios" });
    const patch = () => page.waitForResponse((r) => r.url().endsWith("/api/config") && r.request().method() === "PATCH", { timeout: COLD_ROUTE_TIMEOUT_MS });
    let patches = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/config") && r.method() === "PATCH") patches += 1;
    });

    try {
      await page.goto("/admin/configuracion", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(guardar).toBeEnabled({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await page.getByLabel("Razón social").fill("EJEMPLO S.R.L.");
      await cuit.fill("20123456780");
      await guardar.click();
      await expect(page.getByText("CUIT inválido: revisá los 11 números")).toBeVisible();
      expect(patches).toBe(0);

      await cuit.fill("20123456786");
      const guardado = patch();
      await guardar.click();
      expect((await guardado).status()).toBe(200);
      await expect(cuit).toHaveValue("20-12345678-6");

      await page.reload();
      await expect(cuit).toHaveValue("20-12345678-6", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await cuit.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("datos-legales.png") });
      await page.setViewportSize({ width: 390, height: 780 });
      await cuit.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("datos-legales-390.png") });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      await cuit.fill("");
      const vaciado = patch();
      await guardar.click();
      expect((await vaciado).status()).toBe(200);
      await page.reload();
      await expect(page.getByLabel("Razón social")).toHaveValue("EJEMPLO S.R.L.", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(cuit).toHaveValue("");
    } finally {
      await context.close();
    }
  });
});
