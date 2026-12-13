import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

const PANEL = "main .neumorphic-inset.overflow-y-auto";

/** Descendientes de <main> que scrollean (overflow auto/scroll con contenido de sobra), salvo el contenedor principal. */
async function zonasScrolleables(page: Page): Promise<string[]> {
  return page.evaluate((panel) => {
    const principal = document.querySelector(panel);
    return [...document.querySelectorAll("main *")]
      .filter((el) => el !== principal)
      .filter((el) => {
        const { overflowY } = getComputedStyle(el);
        return (overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1;
      })
      .map((el) => `${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 60)}`);
  }, PANEL);
}

test.describe("catálogo del admin", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  for (const [ancho, alto] of [[1366, 607], [390, 800]] as const) {
    test(`una sola barra de scroll y buscador pegado arriba a ${ancho}x${alto}`, async ({ browser }, info) => {
      test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
      const admin = await loginAs(browser, "admin");
      const { page } = admin;
      try {
        await page.setViewportSize({ width: ancho, height: alto });
        await page.goto("/admin/productos", { timeout: COLD_ROUTE_TIMEOUT_MS });
        const buscador = page.getByRole("searchbox", { name: "Buscar producto por nombre" });
        await expect(buscador).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
        await page.screenshot({ path: info.outputPath(`catalogo-${ancho}-arriba.png`) });

        expect(await zonasScrolleables(page), "zonas con scroll propio").toEqual([]);
        const panel = page.locator(PANEL).first();
        expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight), "el panel scrollea").toBe(true);

        if (ancho > 640) {
          const pegado = await buscador.evaluate((el) => {
            let nodo: HTMLElement | null = el.parentElement;
            while (nodo && getComputedStyle(nodo).position !== "sticky") nodo = nodo.parentElement;
            return nodo ? nodo.getBoundingClientRect().height : null;
          });
          expect(pegado, "buscador y filtros dentro de un bloque sticky").not.toBeNull();
          expect(pegado ?? 0).toBeLessThanOrEqual(alto / 4);
        }

        await panel.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await expect(buscador).toBeInViewport();
        const ultimo = page.locator("h3").filter({ visible: true }).last();
        await expect(ultimo).toBeInViewport();
        await page.screenshot({ path: info.outputPath(`catalogo-${ancho}-abajo.png`) });
        expect(await zonasScrolleables(page), "zonas con scroll propio abajo").toEqual([]);
      } finally {
        await admin.context.close();
      }
    });
  }

  test("seleccionar y editar un producto sigue funcionando", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    const { page } = admin;
    try {
      await page.setViewportSize({ width: 1366, height: 607 });
      await page.goto("/admin/productos", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const primero = page.getByRole("checkbox", { name: /^Seleccionar / }).first();
      await expect(primero).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await primero.check();
      await expect(page.getByText("1 seleccionado", { exact: false })).toBeVisible();
      await page.getByRole("button", { name: /^Editar / }).first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
    } finally {
      await admin.context.close();
    }
  });
});
