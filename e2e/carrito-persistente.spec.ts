import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

const CART_KEY = "deli-gastro-cart:v2";

test.describe("el carrito sobrevive a cerrar y reabrir la app", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("cerrar y reabrir conserva el carrito; cerrar sesión lo borra; un dato roto deja el carrito vacío", async ({ browser }) => {
    test.setTimeout(6 * COLD_ROUTE_TIMEOUT_MS);
    const first = await loginAs(browser, "cliente");
    await first.page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
    const agregar = first.page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first();
    const nombre = ((await agregar.getAttribute("aria-label")) ?? "").replace(/^Agregar /, "").replace(/ al carrito$/, "");
    await agregar.click();
    await expect(first.page.getByRole("link", { name: /^Ver carrito: 1 producto/ })).toBeVisible();

    // Cerrar la app: se pierde la pestaña (sessionStorage) pero no el almacenamiento del dispositivo.
    const state = await first.context.storageState();
    await first.context.close();
    const reopened = await browser.newContext({ storageState: state });
    const page = await reopened.newPage();
    await page.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(page.getByText(nombre).first()).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(page.getByText("Tu carrito está vacío")).toHaveCount(0);

    // Un dato corrupto no rompe nada: carrito vacío.
    await page.evaluate((key) => window.localStorage.setItem(key, "{roto"), CART_KEY);
    await page.reload();
    await expect(page.getByText("Tu carrito está vacío")).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });

    // Cerrar sesión a propósito borra el carrito del dispositivo.
    await page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first().click();
    expect(await page.evaluate((key) => window.localStorage.getItem(key), CART_KEY)).not.toBeNull();
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await page.waitForURL(/\/ingresar|\/login/, { timeout: COLD_ROUTE_TIMEOUT_MS });
    expect(await page.evaluate((key) => window.localStorage.getItem(key), CART_KEY)).toBeNull();
    await reopened.close();
  });
});
