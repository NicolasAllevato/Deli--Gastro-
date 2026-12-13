import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

// «Mis direcciones» y la forma de pago preferida: se cargan en el perfil, el carrito las trae y se pueden borrar.
test.describe("mis direcciones y forma de pago preferida", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("agregar en el perfil, hacerla principal, usarla en el carrito con el pago preferido y borrarla", async ({ browser }) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await loginAs(browser, "cliente");

    try {
      // 1. El cliente demo ya tiene «Casa» como principal.
      await page.goto("/cliente/perfil", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const lista = page.getByRole("list").filter({ has: page.getByText("Casa", { exact: true }) });
      await expect(lista.getByText("Principal", { exact: true })).toHaveCount(1);

      // 2. Agrega otra buscándola en el mapa y la hace principal.
      await page.getByRole("button", { name: "Agregar", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Agregar dirección" });
      await modal.getByLabel(/^Calle/).fill("Defensa");
      await modal.getByLabel(/^Altura/).fill("800");
      await modal.getByLabel(/^Localidad/).fill("San Telmo");
      await modal.getByRole("button", { name: "Defensa 800, San Telmo" }).click();
      await modal.getByRole("button", { name: "Trabajo", exact: true }).click();
      await modal.getByLabel("Hacerla mi dirección principal").check();
      await expect(modal.getByText("Llegamos a esta dirección.")).toBeVisible();

      // Antes de guardar se confirman los datos; en la demo esta dirección no es una coincidencia única, así que avisa.
      await modal.getByRole("button", { name: "Continuar" }).click();
      await expect(modal.getByRole("heading", { name: "Confirmá tus datos" })).toBeFocused();
      const resumen = modal.getByRole("definition");
      await expect(resumen.filter({ hasText: "Trabajo" })).toBeVisible();
      await expect(resumen.filter({ hasText: "Defensa 800, San Telmo" }).first()).toBeVisible();
      await expect(modal.getByText("El mapa no encontró tu dirección exacta: fijate que este sea el lugar correcto.")).toBeVisible();

      // «Corregir» vuelve al formulario con todo lo cargado y el foco en el primer campo.
      await modal.getByRole("button", { name: "Corregir" }).click();
      await expect(modal.getByLabel(/^Calle/)).toBeFocused();
      await expect(modal.getByLabel(/^Calle/)).toHaveValue("Defensa");
      await expect(modal.getByLabel(/^Altura/)).toHaveValue("800");
      await expect(modal.getByRole("button", { name: "Trabajo", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(modal.getByLabel("Hacerla mi dirección principal")).toBeChecked();
      await modal.getByRole("button", { name: "Continuar" }).click();

      await modal.getByRole("button", { name: "Está bien, guardar" }).click();
      await expect(modal).toHaveCount(0, { timeout: COLD_ROUTE_TIMEOUT_MS });
      const trabajo = page.getByRole("listitem").filter({ hasText: "Defensa 800, San Telmo" });
      await expect(trabajo.getByText("Principal", { exact: true })).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: "Av. Corrientes 1234, CABA" }).getByText("Principal", { exact: true })).toHaveCount(0);

      // 3. Forma de pago preferida: Efectivo (sin datos de tarjetas).
      await page.getByRole("radio", { name: "Efectivo" }).click();
      await expect(page.getByText("Guardado", { exact: true })).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page.getByText("Las tarjetas se cargan y guardan en Mercado Pago, no en esta app.")).toBeVisible();

      // 4. El carrito trae la principal y el pago preferido ya elegidos.
      await page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first().click();
      await page.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page.getByRole("button", { name: /Trabajo.*Defensa 800, San Telmo/ })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("radio", { name: "Efectivo" })).toBeChecked();
      const confirmar = page.getByRole("button", { name: /^Confirmar pedido/ });
      await expect(confirmar).toBeEnabled();
      await confirmar.click();
      await expect(page).toHaveURL(/\/cliente\/pedidos\/[^/]+$/, { timeout: COLD_ROUTE_TIMEOUT_MS });

      // 5. Borra la nueva: con confirmación, y «Casa» vuelve a ser la principal.
      await page.goto("/cliente/perfil", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await page.getByRole("button", { name: "Borrar la dirección Trabajo" }).click();
      await page.getByRole("dialog", { name: "¿Borrar esta dirección?" }).getByRole("button", { name: "Borrar", exact: true }).click();
      // La ruta del borrado se compila al primer uso.
      await expect(page.getByText("Defensa 800, San Telmo")).toHaveCount(0, { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page.getByRole("listitem").filter({ hasText: "Av. Corrientes 1234, CABA" }).getByText("Principal", { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
