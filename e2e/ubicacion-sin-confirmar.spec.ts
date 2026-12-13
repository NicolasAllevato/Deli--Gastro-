import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

// Una dirección que el mapa no encuentra como coincidencia única se confirma antes de pedir y el local la ve marcada.
test.describe("ubicación sin confirmar", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("el carrito pide confirmar la dirección nueva y el local ve el aviso en el tablero y el detalle, no el cliente", async ({ browser }) => {
    test.setTimeout(5 * COLD_ROUTE_TIMEOUT_MS);
    const cliente = await loginAs(browser, "cliente");
    const admin = await loginAs(browser, "admin");

    try {
      // 1. Carrito con una dirección nueva: sin la casilla no se puede pedir.
      await cliente.page.goto("/cliente");
      await cliente.page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first().click();
      await cliente.page.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await cliente.page.getByRole("button", { name: /Usar otra dirección/ }).click();
      await cliente.page.getByLabel(/^Calle/).fill("Defensa");
      await cliente.page.getByLabel(/^Altura/).fill("800");
      await cliente.page.getByLabel(/^Localidad/).fill("San Telmo");
      await cliente.page.getByRole("list", { name: "Direcciones encontradas" }).getByRole("button", { name: "Defensa 800, San Telmo" }).first().click();

      await cliente.page.locator("label", { hasText: /^Efectivo$/ }).click();
      const resumen = cliente.page.getByRole("heading", { name: "Confirmá tus datos" });
      await expect(resumen).toBeVisible();
      await expect(cliente.page.getByText("El mapa no encontró tu dirección exacta: fijate que este sea el lugar correcto.")).toBeVisible();
      const confirmar = cliente.page.getByRole("button", { name: /^Confirmar pedido/ });
      await expect(confirmar).toBeDisabled();

      const casilla = cliente.page.getByLabel("Confirmo que la dirección y el lugar del mapa son correctos");
      await casilla.check();
      await expect(confirmar).toBeEnabled();

      // Cambiar la calle desmarca la casilla y obliga a ubicar de nuevo.
      await cliente.page.getByLabel(/^Calle/).fill("Defensas");
      await expect(confirmar).toBeDisabled();
      await cliente.page.getByLabel(/^Calle/).fill("Defensa");
      await cliente.page.getByRole("list", { name: "Direcciones encontradas" }).getByRole("button", { name: "Defensa 800, San Telmo" }).first().click();
      await expect(casilla).not.toBeChecked();
      await casilla.check();
      await expect(confirmar).toBeEnabled();

      // 2. El pedido sale y el seguimiento del cliente no muestra el aviso interno.
      await confirmar.click();
      await expect(cliente.page).toHaveURL(/\/cliente\/pedidos\/[^/]+$/, { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(cliente.page.getByText("Ubicación sin confirmar")).toHaveCount(0);
      const id = cliente.page.url().split("/").pop()!;
      const codigo = `#${id.slice(0, 8).toUpperCase()}`;

      // 3. En el tablero del local aparece marcado; el finalizado de ejemplo con la misma dirección, no.
      await admin.page.goto("/admin/tablero", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const tarjeta = admin.page.getByRole("article").filter({ hasText: codigo });
      await expect(tarjeta.getByText("Ubicación sin confirmar")).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(tarjeta.getByText("Ubicación sin confirmar")).toHaveAttribute("title", /En el mapa: Defensa 800, San Telmo/);
      await expect(admin.page.getByRole("region", { name: "Pedidos Finalizados" }).getByText("Ubicación sin confirmar")).toHaveCount(0);

      // 4. El detalle suma el lugar del mapa y el enlace para ver el punto; es informativo y no bloquea el pedido.
      const detalle = await tarjeta.getByRole("link", { name: codigo }).getAttribute("href");
      await admin.page.goto(detalle!, { timeout: COLD_ROUTE_TIMEOUT_MS });
      const aviso = admin.page.getByRole("note").filter({ hasText: "Ubicación sin confirmar" });
      await expect(aviso).toContainText("En el mapa: Defensa 800, San Telmo", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const enlace = aviso.getByRole("link", { name: "Ver el punto en Google Maps" });
      await expect(enlace).toHaveAttribute("href", /google\.com\/maps\/search\/\?api=1&query=-34\.618/);
      await expect(enlace).toHaveAttribute("rel", /noopener/);
    } finally {
      await cliente.context.close();
      await admin.context.close();
    }
  });

  test("un pedido de ejemplo sin confirmar muestra el aviso en el tablero mientras sigue abierto", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    try {
      await admin.page.goto("/admin/tablero", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const recibidos = admin.page.getByRole("region", { name: "Pedidos Recibidos" });
      await expect(recibidos.getByText("Ubicación sin confirmar").first()).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(admin.page.getByRole("region", { name: "Pedidos Finalizados" }).getByText("Ubicación sin confirmar")).toHaveCount(0);
    } finally {
      await admin.context.close();
    }
  });
});
