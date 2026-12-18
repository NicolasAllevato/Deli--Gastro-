import { expect, test } from "@playwright/test";
import { addConsentCookie, loginAs } from "./helpers";

// El guard de `src/proxy.ts` es la barrera de acceso por rol: se prueba desde el navegador.
test.describe("control de acceso por rol", () => {
  // El e2e corre en modo demo: ahí todo portal sin sesión va a /login (en producción, /cliente* va a /ingresar).
  for (const ruta of ["/admin", "/admin/tablero", "/repartidor", "/cliente/pedidos"]) {
    test(`sin sesión, ${ruta} redirige al login`, async ({ page }) => {
      await page.goto(ruta);
      await expect(page).toHaveURL(/\/login/);
    });
  }

  test("el ingreso del personal ofrece recordar la cuenta, marcado por defecto", async ({ page }, testInfo) => {
    await addConsentCookie(page.context());
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/login");
    const casilla = page.getByRole("checkbox", { name: "Recordar cuenta y mantener la sesión iniciada" });
    await casilla.scrollIntoViewIfNeeded();
    await expect(casilla).toBeChecked();
    await page.screenshot({ path: testInfo.outputPath("login-recordar.png") });
    await casilla.uncheck();
    await expect(casilla).not.toBeChecked();
  });

  test("las APIs protegidas responden 401 sin sesión", async ({ request }) => {
    for (const ruta of ["/api/orders", "/api/whatsapp/config", "/api/couriers"]) {
      const res = await request.get(ruta);
      expect(res.status(), ruta).toBe(401);
    }
  });

  test("un cliente no puede entrar al panel del admin", async ({ browser }) => {
    const { context, page } = await loginAs(browser, "cliente");
    try {
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/login\?redirectTo=%2Fadmin/);
      await expect(page.getByRole("status").filter({ hasText: "Tenés abierta la sesión" })).toContainText("(cliente)");
      const res = await context.request.get("/api/orders");
      expect(res.ok()).toBe(false);
    } finally {
      await context.close();
    }
  });

  test("un repartidor no puede entrar al panel del admin", async ({ browser }) => {
    const { context, page } = await loginAs(browser, "repartidor");
    try {
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/login\?redirectTo=%2Fadmin/);
      await expect(page.getByRole("status").filter({ hasText: "(repartidor)" })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  for (const [rol, ruta, destino] of [
    ["admin", "/cliente", "%2Fcliente"],
    ["admin", "/repartidor", "%2Frepartidor"],
    ["cliente", "/repartidor", "%2Frepartidor"],
  ] as const) {
    test(`un ${rol} no entra a ${ruta} y ve el aviso de sesión abierta`, async ({ browser }) => {
      const { context, page } = await loginAs(browser, rol);
      try {
        await page.goto(ruta);
        await expect(page).toHaveURL(new RegExp(`/login\\?redirectTo=${destino}`));
        await expect(page.getByRole("status").filter({ hasText: "Tenés abierta la sesión" })).toBeVisible();
        await page.getByRole("button", { name: "Cerrar sesión" }).click();
        await expect(page.getByText("Tenés abierta la sesión")).toBeHidden();
        await expect(page).toHaveURL(/\/login/);
      } finally {
        await context.close();
      }
    });
  }

  test("el admin sí entra a su tablero", async ({ browser }) => {
    const { context, page } = await loginAs(browser, "admin");
    try {
      await page.goto("/admin/tablero");
      await expect(page).toHaveURL(/\/admin\/tablero/);
    } finally {
      await context.close();
    }
  });
});
