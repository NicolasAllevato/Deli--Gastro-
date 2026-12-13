import { expect, test } from "@playwright/test";
import { LEGAL_DOCUMENTS } from "../src/lib/legal/documents";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, type DemoRole } from "./helpers";

// Quien aceptó la Política de privacidad anterior (todavía válida) entra sin volver a aceptar y ve un aviso de cambios.
const MARCA_ANTERIOR = LEGAL_DOCUMENTS.map((d) => `${d.id}@${d.stillValid[0] ?? d.version}`).join("|");

async function capturar(page: import("@playwright/test").Page, testInfo: import("@playwright/test").TestInfo, name: string) {
  const original = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 800 });
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  if (original) await page.setViewportSize(original);
}

const PORTALES: Array<{ role: DemoRole; ruta: string }> = [
  { role: "cliente", ruta: "/cliente" },
  { role: "admin", ruta: "/admin/ejecutivo" },
  { role: "repartidor", ruta: "/repartidor" },
];

test.describe("aviso de cambios en la Política de privacidad", () => {
  for (const { role, ruta } of PORTALES) {
    test(`${role}: con la marca anterior entra sin aceptar de nuevo, ve el aviso y «Entendido» lo oculta para siempre`, async ({ browser }, testInfo) => {
      test.setTimeout(180_000);
      const { context, page } = await loginAs(browser, role, { legalMark: MARCA_ANTERIOR });
      try {
        await page.goto(ruta, { timeout: COLD_ROUTE_TIMEOUT_MS });
        await expect(page).not.toHaveURL(/aceptar-terminos/);

        const aviso = page.getByRole("complementary", { name: "Aviso de cambios en la Política de privacidad" });
        await expect(aviso).toBeVisible();
        await expect(aviso).toContainText("No hace falta que hagas nada.");
        await expect(aviso.getByRole("link", { name: "Ver cambios" })).toHaveAttribute("href", "/privacidad");
        await capturar(page, testInfo, `aviso-${role}-390`);

        await aviso.getByRole("button", { name: "Entendido" }).click();
        await expect(aviso).toBeHidden();

        await page.reload({ timeout: COLD_ROUTE_TIMEOUT_MS });
        await expect(page).not.toHaveURL(/aceptar-terminos/);
        await expect(page.getByTestId("legal-update-notice")).toHaveCount(0);
      } finally {
        await context.close();
      }
    });
  }

  test("con la versión vigente el aviso no aparece", async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await loginAs(browser, "cliente");
    try {
      await page.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page).toHaveURL(/\/cliente$/);
      await expect(page.getByTestId("legal-update-notice")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
