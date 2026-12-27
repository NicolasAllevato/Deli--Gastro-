import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs } from "./helpers";

test("si no se pudo leer la configuración, no deja guardar hasta que cargue", async ({ browser }) => {
  test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
  const { context, page } = await loginAs(browser, "admin");
  const guardar = page.getByRole("button", { name: "Guardar cambios" });
  const aviso = page.getByText("No se pudo leer la configuración guardada");
  let falla: "servidor" | "red" | null = "servidor";
  await page.route("**/api/config", (route) => {
    if (falla === "servidor") return route.fulfill({ status: 500, json: { error: "Error interno." } });
    return falla === "red" ? route.abort() : route.continue();
  });

  try {
    await page.goto("/admin/configuracion", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(aviso).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(guardar).toBeDisabled();
    await expect(page.getByLabel("Dirección del local")).toHaveCount(0);
    await page.getByRole("tab", { name: "Puntos" }).click();
    await expect(aviso).toBeVisible();

    falla = "red";
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(aviso).toBeVisible();
    await expect(guardar).toBeDisabled();

    falla = null;
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(guardar).toBeEnabled({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(aviso).toHaveCount(0);
    await page.getByRole("tab", { name: "General" }).click();
    await expect(page.getByLabel("Dirección del local")).toBeVisible();
  } finally {
    await context.close();
  }
});
