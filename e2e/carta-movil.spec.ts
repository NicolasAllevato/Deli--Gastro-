import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";
import { mockCartaEstructurada } from "./support/carta-demo";

test("en el móvil, la cabecera de cada sección muestra el nombre sin encimarse con los controles", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  await page.setViewportSize({ width: 360, height: 800 });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });

  const cabecera = page.locator("article[aria-label^='Sección '] > header").first();
  await expect(cabecera).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS * 2 });
  await cabecera.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("carta-movil.png") });

  const nombre = await cabecera.locator("button[aria-expanded] span.truncate").boundingBox();
  const contador = await cabecera.getByText(/líneas? visibles?/).boundingBox();
  const activa = await cabecera.getByText("Activa", { exact: true }).boundingBox();
  const caja = await cabecera.boundingBox();
  if (!nombre || !contador || !activa || !caja) throw new Error("No se pudieron medir los elementos de la cabecera.");

  expect(nombre.width).toBeGreaterThan(40);
  expect(contador.y).toBeGreaterThanOrEqual(nombre.y + nombre.height - 1);
  expect(activa.y).toBeGreaterThanOrEqual(contador.y + contador.height - 1);
  expect(nombre.x + nombre.width).toBeLessThanOrEqual(caja.x + caja.width);
  const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(desborde).toBeLessThanOrEqual(0);
  await context.close();
});
