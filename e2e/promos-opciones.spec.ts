import { expect, test } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

const PROMO = "Promo Pizza + bebida";

test.describe("opciones de una promo definidas en el admin", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("la pizza (un solo producto) viene incluida y el cliente elige la bebida al pedir", async ({ browser }) => {
    test.setTimeout(8 * COLD_ROUTE_TIMEOUT_MS);
    const { page: admin } = await loginAs(browser, "admin");
    await admin.goto("/admin/promos", { timeout: COLD_ROUTE_TIMEOUT_MS });

    const seccion = admin.getByRole("region", { name: "Qué elige el cliente" });
    await expect(seccion.getByText(/promos no tienen opciones/)).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await seccion.getByRole("button", { name: new RegExp(PROMO.replace("+", "\\+")) }).first().click();

    await seccion.getByRole("button", { name: "Agregar grupo" }).click();
    await seccion.getByLabel("Nombre").first().fill("Pizza");
    await seccion.getByLabel("Buscar producto para Pizza").fill("margarita");
    await seccion.getByRole("button", { name: "Agregar Pizza Margarita" }).click();
    await expect(seccion.getByText(/^Viene incluido: 1/)).toBeVisible();

    await seccion.getByRole("button", { name: "Agregar grupo" }).click();
    await seccion.getByLabel("Nombre").nth(1).fill("Bebida");
    await seccion.getByLabel("Buscar producto para Bebida").fill("limonada");
    await seccion.getByRole("button", { name: "Agregar Limonada con Menta" }).click();
    await seccion.getByLabel("Buscar producto para Bebida").fill("cerveza");
    await seccion.getByRole("button", { name: "Agregar Cerveza Artesanal IPA" }).click();

    // Un producto que no es de Fudo no se puede inventar: sin resultados en la búsqueda.
    await seccion.getByLabel("Buscar producto para Bebida").fill("producto inventado");
    await expect(seccion.getByText("No hay productos de Fudo con ese nombre")).toBeVisible();

    const guardado = admin.waitForResponse((r) => r.url().endsWith("/api/admin/promos-opciones") && r.request().method() === "PUT");
    await seccion.getByRole("button", { name: `Guardar las opciones de ${PROMO}` }).click();
    expect((await guardado).status()).toBe(200);
    await expect(seccion.getByText(/Guardado\./)).toBeVisible();

    const { page: cliente } = await loginAs(browser, "cliente");
    await cliente.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await cliente.getByRole("button", { name: `Agregar ${PROMO} al carrito` }).first().click();

    const dialogo = cliente.getByRole("dialog");
    await expect(dialogo.getByText("Incluye: 1 Pizza Margarita")).toBeVisible();
    await expect(dialogo.getByText("Elegidos 0 de 1")).toHaveCount(1);
    await expect(dialogo.getByRole("button", { name: /^Agregar ·/ })).toBeDisabled();
    await dialogo.getByRole("button", { name: "Agregar Limonada con Menta" }).click();
    await expect(dialogo.getByText("Elegidos 1 de 1")).toHaveCount(1);
    await dialogo.getByRole("button", { name: "Agregar", exact: true }).click();

    await cliente.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(cliente.getByText("1 Limonada con Menta")).toBeVisible();
    await cliente.getByRole("button", { name: "Av. Corrientes 1234, CABA" }).click();
    await cliente.locator("label", { hasText: /^Efectivo$/ }).click();
    const confirmar = cliente.getByRole("button", { name: /^Confirmar pedido/ });
    await expect(confirmar).toBeEnabled();
    await confirmar.click();
    await expect(cliente).toHaveURL(/\/cliente\/pedidos\/[^/]+$/, { timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(cliente.getByText(/Pizza Margarita/).first()).toBeVisible();
  });

  test("en 390 px un grupo con 7 productos y nombres largos no desborda ni corta textos", async ({ browser }) => {
    test.setTimeout(6 * COLD_ROUTE_TIMEOUT_MS);
    await resetDemo(browser);
    const { page: admin } = await loginAs(browser, "admin");
    await admin.setViewportSize({ width: 390, height: 844 });
    await admin.goto("/admin/promos", { timeout: COLD_ROUTE_TIMEOUT_MS });
    const seccion = admin.getByRole("region", { name: "Qué elige el cliente" });
    await expect(seccion.getByText(/promos no tienen opciones/)).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await seccion.getByRole("button", { name: new RegExp(PROMO.replace("+", "\\+")) }).first().click();
    await seccion.getByRole("button", { name: "Agregar grupo" }).click();
    await seccion.getByLabel("Nombre").first().fill("Elegí tu pizza o tu hamburguesa favorita");
    for (const [busqueda, nombre] of [
      ["margarita", "Pizza Margarita"], ["napolitana", "Pizza Napolitana"], ["pepperoni", "Pizza Pepperoni"],
      ["clasica", "Hamburguesa Clásica"], ["doble", "Hamburguesa Doble BBQ"], ["veggie", "Hamburguesa Veggie"], ["cerveza", "Cerveza Artesanal IPA"],
    ] as const) {
      await seccion.getByLabel(/^Buscar producto para/).first().fill(busqueda);
      await seccion.getByRole("button", { name: `Agregar ${nombre}` }).click();
    }
    await expect(seccion.getByRole("list", { name: /^Productos de/ }).getByRole("listitem")).toHaveCount(7);
    await seccion.scrollIntoViewIfNeeded();

    const problemas = await admin.evaluate(() => {
      const section = document.querySelector("#promo-opciones-title")!.closest("section")!;
      const found: string[] = [];
      if (document.documentElement.scrollWidth > window.innerWidth) found.push("la página se desborda en horizontal");
      for (const el of section.querySelectorAll<HTMLElement>("*")) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.right > window.innerWidth + 1) found.push(`se sale por la derecha: ${el.tagName} ${(el.textContent ?? "").slice(0, 30)}`);
        if (getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth) found.push(`texto cortado: ${(el.textContent ?? "").slice(0, 30)}`);
      }
      return found;
    });
    expect(problemas).toEqual([]);
  });
});
