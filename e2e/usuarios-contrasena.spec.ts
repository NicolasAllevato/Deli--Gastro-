import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_PERMISSIONS } from "../src/lib/auth/permissions";
import { COLD_ROUTE_TIMEOUT_MS, loginAs } from "./helpers";

// La gestión de usuarios exige D1 y la demo no la tiene: el listado y el guardado se responden desde acá.
const GERENTE = {
  id: "u-gerente", name: "Gerente Prueba", email: "gerente@local.test", staff_role: "gerente",
  permissions: DEFAULT_PERMISSIONS.gerente, banned: false, welcome_pending: false,
  createdAt: "2026-12-16T00:00:00.000Z", isSuperOwner: false, canEdit: true,
};

async function openEdit(page: Page) {
  await page.route("**/api/admin/usuarios", (route) =>
    route.fulfill({ json: { users: [GERENTE], couriers: [], currentUserId: "u-dueno", isSuperOwner: true, superOwnerConfigured: true } }));
  await page.goto("/admin/usuarios");
  await page.getByRole("button", { name: /editar/i }).first().click({ timeout: COLD_ROUTE_TIMEOUT_MS });
  return page.getByRole("dialog");
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test(`el ojo muestra y oculta la contraseña nueva (${viewport.width}px)`, async ({ browser }) => {
    test.setTimeout(COLD_ROUTE_TIMEOUT_MS + 60_000);
    const { context, page } = await loginAs(browser, "admin");
    await page.setViewportSize(viewport);
    const dialog = await openEdit(page);
    const input = dialog.getByLabel("Nueva contraseña");
    await input.fill("clave-de-prueba-1");
    await expect(input).toHaveAttribute("type", "password");

    await dialog.getByRole("button", { name: "Mostrar contraseña" }).click();
    await expect(input).toHaveAttribute("type", "text");
    await expect(input).toHaveValue("clave-de-prueba-1");

    const eye = dialog.getByRole("button", { name: "Ocultar contraseña" });
    const [inputBox, eyeBox] = [await input.boundingBox(), await eye.boundingBox()];
    if (!inputBox || !eyeBox) throw new Error("El campo o el ojo no están visibles.");
    expect(eyeBox.x + eyeBox.width).toBeLessThanOrEqual(inputBox.x + inputBox.width);
    expect(Math.min(eyeBox.width, eyeBox.height)).toBeGreaterThanOrEqual(44);

    let sent: unknown = null;
    await page.route(`**/api/admin/usuarios/${GERENTE.id}`, (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ json: { user: GERENTE } });
    });
    await eye.click();
    await expect(input).toHaveAttribute("type", "password");
    await dialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toEqual({ password: "clave-de-prueba-1" });
    await context.close();
  });
}
