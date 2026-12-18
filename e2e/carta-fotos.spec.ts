import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";
import { mockCartaEstructurada } from "./support/carta-demo";

// PNG de 1x1 píxel: alcanza para que el navegador lo decodifique y lo comprima como una foto real.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const foto = (name: string) => ({ name, mimeType: "image/png", buffer: PNG });

/** Reintenta el clic hasta que el modal abre: en `next dev` el botón puede estar visible antes de hidratarse. */
async function abrirFotos(page: Page) {
  const modal = page.getByRole("dialog");
  await expect(async () => {
    await page.getByRole("button", { name: "Cargar fotos" }).click({ timeout: 5_000 });
    await expect(modal).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: COLD_ROUTE_TIMEOUT_MS * 2 });
  return modal;
}

test("revisión masiva de fotos a 360 px: coincidencia, plato asignado a mano y resultado real", async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  await page.setViewportSize({ width: 360, height: 800 });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });

  const modal = await abrirFotos(page);
  await modal.locator("input[type=file][multiple]").setInputFiles([
    foto("Pizza Margarita.png"),
    foto("pizza-napolitana-1.png"),
    foto("IMG_0001.png"),
    foto("pizza margarita copia.png"),
  ]);

  await expect(modal.getByRole("heading", { name: "Revisá las fotos antes de subir" })).toBeVisible();
  await expect(modal.getByText("Reemplaza la foto actual").first()).toBeVisible();
  await expect(modal.getByText("Sugerida, revisala")).toBeVisible();
  await expect(modal.getByText("Sin plato")).toBeVisible();
  await expect(modal.getByText("Dos fotos para el mismo plato")).toHaveCount(2);
  await expect(modal.getByRole("button", { name: "Subir 1 foto" })).toBeVisible();

  await modal.getByRole("button", { name: "Quitar la foto pizza margarita copia.png" }).click();
  await expect(modal.getByText("Dos fotos para el mismo plato")).toHaveCount(0);
  await modal.getByLabel("Plato para IMG_0001.png", { exact: true }).selectOption({ label: "Volcán de Cacao · Postres" });
  await expect(modal.getByText("Sin plato")).toHaveCount(0);

  const subir = modal.getByRole("button", { name: "Subir 3 fotos" });
  await expect(subir).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("fotos-revision-movil.png") });

  await expect(modal.getByText("Va a: Volcán de Cacao · Postres")).toBeVisible();

  const controles = {
    subir,
    cancelar: modal.getByRole("button", { name: "Cancelar" }),
    quitar: modal.getByRole("button", { name: "Quitar la foto IMG_0001.png" }),
    plato: modal.getByLabel("Plato para IMG_0001.png", { exact: true }),
    buscar: modal.getByLabel("Buscar plato para IMG_0001.png"),
  };
  for (const [nombre, control] of Object.entries(controles)) {
    const medidas = await control.evaluate((el) => ({ layout: (el as HTMLElement).offsetHeight, visible: el.getBoundingClientRect().height, minAlto: getComputedStyle(el).minHeight, clases: el.className }));
    expect(medidas.layout, `alto de «${nombre}»: ${JSON.stringify(medidas)}`).toBeGreaterThanOrEqual(44);
  }
  const desborde = await modal.evaluate((el) =>
    Math.max(...[el, ...el.querySelectorAll(":scope > div")].map((n) => n.scrollWidth - n.clientWidth)),
  );
  expect(desborde).toBeLessThanOrEqual(0);

  await subir.click();
  await expect(modal.getByText("Terminó: 3 fotos subidas, 0 con error.")).toBeVisible({ timeout: 180_000 });
  await expect(modal.getByText("Lista", { exact: true })).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath("fotos-resultado-movil.png") });

  const res = await context.request.get("/api/products");
  const { products } = (await res.json()) as { products: Array<{ name: string; image_url: string }> };
  for (const nombre of ["Pizza Margarita", "Pizza Napolitana", "Volcán de Cacao"]) {
    expect(products.find((p) => p.name === nombre)?.image_url, nombre).toMatch(/^data:image\//);
  }

  await modal.getByRole("button", { name: "Listo" }).click();
  await expect(modal.getByRole("heading", { name: "Fotos de productos" })).toBeVisible();
  await context.close();
});

test("el buscador filtra los productos por nombre sin importar tildes ni mayúsculas", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  await page.setViewportSize({ width: 360, height: 800 });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });
  const modal = await abrirFotos(page);
  const buscador = modal.getByRole("searchbox", { name: "Buscar producto por nombre o categoría" });

  await buscador.fill("VOLCAN");
  await expect(modal.getByText("Volcán de Cacao", { exact: true })).toBeVisible();
  await expect(modal.getByText("Pizza Margarita", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("fotos-buscador-movil.png") });

  await buscador.fill("zzz");
  await expect(modal.getByText("No encontramos productos con «zzz».")).toBeVisible();
  await buscador.fill("");
  await expect(modal.getByText("Pizza Margarita", { exact: true })).toBeVisible();
  await context.close();
});

test("cerrar a mitad de la revisión avisa antes de perder el avance", async ({ browser }) => {
  test.setTimeout(300_000);
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  await page.setViewportSize({ width: 360, height: 800 });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });
  const modal = await abrirFotos(page);
  await modal.locator("input[type=file][multiple]").setInputFiles([foto("Pizza Margarita.png")]);
  await modal.getByRole("button", { name: "Cerrar" }).click();
  await expect(modal.getByRole("alert")).toContainText("se pierde el avance");
  await modal.getByRole("button", { name: "Seguir acá" }).click();
  await expect(modal.getByRole("button", { name: "Subir 1 foto" })).toBeVisible();
  await context.close();
});
