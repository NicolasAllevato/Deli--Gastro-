import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

const MEDIOS = "/api/admin/mercadopago/medios";

async function cambiarMedio(page: Page, nombre: string, activo: boolean): Promise<void> {
  const interruptor = page.getByRole("switch", { name: nombre, exact: true });
  await expect(interruptor).toBeEnabled({ timeout: COLD_ROUTE_TIMEOUT_MS });
  const guardado = page.waitForResponse((r) => r.url().endsWith(MEDIOS) && r.request().method() === "PUT", { timeout: COLD_ROUTE_TIMEOUT_MS });
  await interruptor.click();
  expect((await guardado).status()).toBe(200);
  await expect(interruptor).toHaveAttribute("aria-checked", String(activo));
}

test.describe("medios de pago configurables", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("lo que el dueño apaga deja de ofrecerse y el servidor lo rechaza", async ({ browser }) => {
    test.setTimeout(6 * COLD_ROUTE_TIMEOUT_MS);
    const cliente = await loginAs(browser, "cliente");
    const admin = await loginAs(browser, "admin");
    const radios = cliente.page.getByRole("radio", { name: /^(Mercado Pago|Efectivo|Tarjeta)$/ });

    try {
      await cliente.page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await cliente.page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first().click();
      await cliente.page.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(radios).toHaveCount(2);
      await expect(cliente.page.getByRole("radio", { name: "Mercado Pago" })).toBeChecked();

      await admin.page.goto("/admin/configuracion", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await admin.page.getByRole("tab", { name: "Pagos" }).click();
      await cambiarMedio(admin.page, "Mercado Pago", false);

      await cliente.page.reload();
      await expect(radios).toHaveCount(1);
      await expect(cliente.page.getByRole("radio", { name: "Efectivo" })).toBeChecked();

      await cambiarMedio(admin.page, "Efectivo", false);
      await cliente.page.reload();
      await expect(radios).toHaveCount(0);
      await expect(cliente.page.getByText("El local no tiene medios de pago habilitados")).toBeVisible();

      await cambiarMedio(admin.page, "Mercado Pago", true);
      await cambiarMedio(admin.page, "Efectivo", true);
      await cliente.page.reload();
      await expect(radios).toHaveCount(2);

      const ajeno = await cliente.context.request.put(MEDIOS, { data: { efectivo: false, mercado_pago: false } });
      expect([401, 403]).toContain(ajeno.status());
    } finally {
      await Promise.all([cliente.context.close(), admin.context.close()]);
    }
  });

  test("la forma de pago y los interruptores entran en un celular angosto", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const cliente = await loginAs(browser, "cliente");
    const admin = await loginAs(browser, "admin");
    try {
      await cliente.page.setViewportSize({ width: 320, height: 720 });
      await admin.page.setViewportSize({ width: 320, height: 720 });

      await cliente.page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await cliente.page.getByRole("button", { name: /^Agregar .+ al carrito$/ }).first().click();
      await cliente.page.goto("/cliente/carrito", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const pago = cliente.page.getByRole("group", { name: "Forma de pago" });
      await pago.scrollIntoViewIfNeeded();
      await cliente.page.screenshot({ path: info.outputPath("carrito-320.png") });

      await admin.page.goto("/admin/configuracion", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await admin.page.getByRole("tab", { name: "Pagos" }).click();
      const interruptor = admin.page.getByRole("switch", { name: "Efectivo", exact: true });
      await expect(interruptor).toBeEnabled({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await interruptor.scrollIntoViewIfNeeded();
      await admin.page.screenshot({ path: info.outputPath("admin-320.png") });

      for (const page of [cliente.page, admin.page]) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      }
    } finally {
      await Promise.all([cliente.context.close(), admin.context.close()]);
    }
  });
});
