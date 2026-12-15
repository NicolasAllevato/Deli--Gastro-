import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { loginAs } from "./helpers";

const BASE = String(process.env.E2E_BASE_URL ?? `http://localhost:${process.env.E2E_PORT ?? 5290}`);
const SAME_ORIGIN = { origin: new URL(BASE).origin };

/** Adjunta la pantalla al informe de Playwright, en celular y escritorio. */
async function capture(page: Page, info: TestInfo, name: string) {
  const original = page.viewportSize();
  for (const [width, height] of [[390, 800], [1366, 768]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se cierra con una transición al pasar a celular.
    await page.waitForTimeout(800);
    await info.attach(`${name}-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
  if (original) await page.setViewportSize(original);
}

// Modo demo: el envío es simulado, nunca sale nada a Meta. Los clientes de ejemplo traen 6 que pueden recibir la invitación.
test.describe("campaña «Invitar a crear su cuenta»", () => {
  test("permiso en la ficha, vista previa, plantilla, confirmación y envío en tandas", async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const { context, page } = await loginAs(browser, "admin");
    try {
      const saved = await context.request.put("/api/whatsapp/config", {
        data: { phoneNumberId: "123456789", wabaId: "987654321", accessToken: "token-demo" },
        headers: SAME_ORIGIN,
      });
      expect(saved.ok()).toBe(true);

      // La plantilla nueva se ve con su imagen y su botón, y se manda a revisión desde Plantillas (en demo queda aprobada).
      await page.goto("/admin/plantillas");
      const card = page.getByRole("listitem").filter({ hasText: "Invitación a crear la cuenta" });
      await expect(card.getByAltText("Imagen de cabecera de la plantilla")).toBeVisible();
      await expect(card.getByText("Crear mi cuenta")).toBeVisible();
      const crear = card.getByRole("button", { name: "Crear en Meta" });
      if (await crear.isVisible()) {
        await crear.click();
        await expect(page.getByRole("status").filter({ hasText: "Plantilla enviada a Meta" })).toBeVisible();
      }

      await capture(page, testInfo, "plantillas");

      await page.goto("/admin/campanas");
      await page.getByRole("tab", { name: "Invitar a crear su cuenta" }).click();

      // Permiso por cliente: se puede marcar, y quien pidió BAJA no se puede reactivar.
      await page.getByLabel("Nombre o teléfono").fill("Hernán");
      const hernan = page.getByRole("listitem").filter({ hasText: "Hernán Paz" });
      await hernan.getByRole("switch", { name: "Acepta recibir novedades por WhatsApp" }).click();
      await expect(hernan.getByRole("switch")).toHaveAttribute("aria-checked", "true");
      await page.getByLabel("Nombre o teléfono").fill("Diego");
      const diego = page.getByRole("listitem").filter({ hasText: "Diego Luna" });
      await expect(diego.getByText("Pidió BAJA")).toBeVisible();
      await expect(diego.getByRole("switch")).toBeDisabled();

      await page.getByRole("button", { name: "Ver a cuántos llega" }).click();
      await expect(page.getByText(/La recibirían \d+ clientes/)).toBeVisible();
      await expect(page.getByText("Ya tienen cuenta")).toBeVisible();
      await page.getByText(/Ver quiénes la reciben \(\d+\)/).click();
      await expect(page.getByRole("list", { name: "Clientes que la reciben" }).getByRole("listitem").first()).toBeVisible();

      await page.getByRole("button", { name: "Enviar invitación" }).click();
      await expect(page.getByText(/Vas a enviar la invitación a \d+ clientes\./)).toBeVisible();
      await capture(page, testInfo, "confirmar");
      await page.getByRole("button", { name: "Sí, enviar" }).click();

      const historial = page.getByRole("region", { name: "Historial" });
      await expect(historial.getByText("Terminada")).toBeVisible({ timeout: 30_000 });
      await expect(historial.getByText("Se registraron")).toBeVisible();

      await capture(page, testInfo, "terminada");

      // Ya invitados no vuelven a entrar.
      await page.getByRole("button", { name: "Ver a cuántos llega" }).click();
      await expect(page.getByText("Hoy no la recibiría nadie.")).toBeVisible();
      await expect(page.getByText("Ya invitados antes")).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
