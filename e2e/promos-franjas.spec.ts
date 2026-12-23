import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

const PROMO = "Promo 2 medialunas + infusión";

/** Hora de Buenos Aires corrida `hours` horas, en HH:MM. */
const horaLocal = (hours: number): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit" }).format(new Date(Date.now() + hours * 3_600_000));

async function guardar(page: Page): Promise<void> {
  const respuesta = page.waitForResponse((r) => r.url().endsWith("/api/config") && r.request().method() === "PATCH", { timeout: COLD_ROUTE_TIMEOUT_MS });
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  expect((await respuesta).status()).toBe(200);
}

async function cargarMerienda(page: Page, desde: string, hasta: string): Promise<void> {
  const merienda = page.getByRole("group", { name: "Merienda", exact: true });
  await merienda.getByLabel("Desde").fill(desde);
  await merienda.getByLabel("Hasta").fill(hasta);
}

test.describe("horarios de desayuno y merienda", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("la promo elegida para la merienda se ve en el portal solo en ese horario", async ({ browser }) => {
    test.setTimeout(8 * COLD_ROUTE_TIMEOUT_MS);
    const { page: admin } = await loginAs(browser, "admin");
    await admin.goto("/admin/promos", { timeout: COLD_ROUTE_TIMEOUT_MS });
    const creada = await admin.evaluate(async (name) => {
      const { categories } = (await (await fetch("/api/products")).json()) as { categories: { id: string }[] };
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, price: 5500, category_id: categories[0]!.id, show_in_portal: true }),
      });
      return { status: res.status, body: await res.text() };
    }, PROMO);
    expect(creada.status, creada.body).toBeLessThan(300);
    await admin.reload();

    const tilde = admin.getByRole("list", { name: "Promos de merienda" }).getByRole("checkbox", { name: PROMO });
    await expect(tilde).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
    await tilde.check();
    const tarjeta = admin.getByRole("listitem").filter({ hasText: PROMO }).filter({ hasText: "Programación guardada" });
    await tarjeta.getByText("Programación y visibilidad").click();
    await expect(tarjeta.getByRole("button", { name: "Merienda" })).toHaveAttribute("aria-pressed", "true");

    await admin.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(admin.getByRole("alert").filter({ hasText: "falta cargar ese horario" })).toBeVisible();

    await cargarMerienda(admin, horaLocal(-1), horaLocal(1));
    await guardar(admin);
    for (const width of [1280, 360]) {
      await admin.setViewportSize({ width, height: 900 });
      await admin.locator("#franjas-title").evaluate((el) => el.scrollIntoView({ block: "start" }));
      if (process.env.CAPTURAS) await admin.screenshot({ path: `${process.env.CAPTURAS}/franjas-${width}.png` });
      expect(await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }

    await admin.reload();
    await expect(tilde).toBeChecked({ timeout: COLD_ROUTE_TIMEOUT_MS });

    const { page: cliente } = await loginAs(browser, "cliente");
    await cliente.goto("/cliente", { timeout: COLD_ROUTE_TIMEOUT_MS });
    await expect(cliente.getByText(PROMO).filter({ visible: true }).first()).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });

    await cargarMerienda(admin, horaLocal(2), horaLocal(3));
    await guardar(admin);
    await expect.poll(async () => {
      await cliente.reload();
      await expect(cliente.locator("#menu-title").filter({ visible: true })).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      return cliente.getByText(PROMO).filter({ visible: true }).count();
    }, { timeout: COLD_ROUTE_TIMEOUT_MS }).toBe(0);
  });
});
