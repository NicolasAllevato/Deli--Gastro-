import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

// Modo demo: los clientes de ejemplo traen a Hernán Paz (sin cuenta, sin permiso) y a Diego Luna (pidió BAJA).
test.describe("lista de clientes", () => {
  test("se ve la lista, se busca, se filtra y se entra sin desborde en celular", async ({ browser }) => {
    const { context, page } = await loginAs(browser, "admin");
    try {
      await page.goto("/admin/clientes");
      await expect(page.getByRole("heading", { name: "Clientes", exact: true })).toBeVisible();
      await expect(page.getByText(/^\d+ clientes$/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Exportar CSV" }).or(page.getByRole("link", { name: "Exportar CSV" }))).toBeVisible();

      await page.getByLabel("Nombre o teléfono").fill("Diego");
      const diego = page.getByRole("listitem").filter({ hasText: "Diego Luna" });
      await expect(diego).toBeVisible();
      await expect(diego.getByText("Pidió BAJA")).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: "Hernán Paz" })).toHaveCount(0);

      await page.getByLabel("Nombre o teléfono").fill("zzzz-no-existe");
      await expect(page.getByText("No encontramos clientes con eso.")).toBeVisible();

      await page.getByLabel("Nombre o teléfono").fill("");
      await page.getByLabel("Mostrar").selectOption("baja");
      await expect(page.getByRole("listitem").filter({ hasText: "Diego Luna" })).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: "Hernán Paz" })).toHaveCount(0);

      await page.setViewportSize({ width: 360, height: 780 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow).toBe(false);
    } finally {
      await context.close();
    }
  });
});
