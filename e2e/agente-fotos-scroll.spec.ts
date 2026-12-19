import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";
import { mockCartaEstructurada } from "./support/carta-demo";

const CAPTURAS = process.env.E2E_CAPTURAS ?? join(tmpdir(), "capturas-agente-fotos");
mkdirSync(CAPTURAS, { recursive: true });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const foto = (name: string) => ({ name, mimeType: "image/png", buffer: PNG });

async function abrirFotos(page: Page) {
  const modal = page.getByRole("dialog");
  await expect(async () => {
    if (!(await modal.isVisible())) await page.getByRole("button", { name: "Cargar fotos" }).click({ timeout: 5_000 });
    await expect(modal).toBeVisible({ timeout: 8_000 });
  }).toPass({ timeout: COLD_ROUTE_TIMEOUT_MS * 2 });
  return modal;
}

async function entrarACarta(browser: Parameters<typeof loginAs>[0], ancho: number, alto: number) {
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  await page.setViewportSize({ width: ancho, height: alto });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });
  return { context, page };
}

test("las flechas, Re Pág, Av Pág, Inicio y Fin mueven la zona principal del admin", async ({ browser }) => {
  test.setTimeout(420_000);
  const { context, page } = await entrarACarta(browser, 1100, 500);
  const principal = page.locator("[data-scroll-main]");
  await expect(principal).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS * 2 });
  await expect.poll(() => principal.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 }).toBeGreaterThan(100);

  await page.mouse.move(600, 300);
  await page.mouse.down();
  await page.mouse.up();
  const pos = () => principal.evaluate((el) => Math.round(el.scrollTop));

  await page.keyboard.press("ArrowDown");
  await expect.poll(pos).toBeGreaterThan(0);
  const tras1 = await pos();
  await page.keyboard.press("PageDown");
  await expect.poll(pos).toBeGreaterThan(tras1 + 100);
  await page.keyboard.press("End");
  await expect.poll(async () => principal.evaluate((el) => el.scrollHeight - el.clientHeight - Math.round(el.scrollTop))).toBeLessThanOrEqual(1);
  await page.keyboard.press("Home");
  await expect.poll(pos).toBe(0);

  // En una tecla que no mueve nada (ya estamos arriba) no se bloquea el comportamiento normal.
  const bloqueada = await page.evaluate(() => {
    const e = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(bloqueada).toBe(false);
  await context.close();
});

test("cuadro de fotos: un solo scroll con barra ancha, buscador pegado arriba, flechas y carpeta (360 px y escritorio)", async ({ browser }) => {
  test.setTimeout(420_000);
  const { context, page } = await entrarACarta(browser, 360, 640);
  const modal = await abrirFotos(page);
  const cuerpo = modal.locator("[data-modal-body]");
  const buscador = modal.getByRole("searchbox", { name: "Buscar producto por nombre o categoría" });
  await expect(buscador).toBeVisible();

  const desbordantes = await modal.evaluate((dialog) =>
    [...dialog.querySelectorAll("*")].filter((el) => {
      const o = getComputedStyle(el).overflowY;
      return (o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight + 1;
    }).length,
  );
  expect(desbordantes, "solo el cuerpo del cuadro tiene scroll").toBe(1);

  const ancho = await cuerpo.evaluate((el) => getComputedStyle(el, "::-webkit-scrollbar").width);
  expect(ancho).toBe("14px");
  expect(await cuerpo.evaluate((el) => el.className)).toContain("scroll-wide");

  const desborde = await modal.evaluate((el) => Math.max(...[el, ...el.querySelectorAll(":scope > div")].map((n) => n.scrollWidth - n.clientWidth)));
  expect(desborde).toBeLessThanOrEqual(0);
  for (const nombre of ["Elegir carpeta", "Subir todas juntas"]) {
    const alto = await modal.getByRole("button", { name: nombre }).evaluate((el) => (el as HTMLElement).offsetHeight);
    expect(alto, nombre).toBeGreaterThanOrEqual(44);
  }

  // Flechas con el cuadro abierto: se mueve el cuerpo del cuadro, no la página de atrás.
  await modal.getByRole("button", { name: "Cerrar", exact: true }).focus();
  await page.keyboard.press("PageDown");
  await expect.poll(() => cuerpo.evaluate((el) => Math.round(el.scrollTop))).toBeGreaterThan(0);

  // El buscador queda pegado arriba mientras se baja y no deja ver las tarjetas por detrás.
  const topBuscador = await buscador.evaluate((el) => el.getBoundingClientRect().top - (el.closest("[data-modal-body]") as HTMLElement).getBoundingClientRect().top);
  expect(topBuscador).toBeLessThan(120);
  const fondo = await buscador.evaluate((el) => getComputedStyle(el.parentElement as HTMLElement).backgroundColor);
  expect(fondo).not.toBe("rgba(0, 0, 0, 0)");
  await page.screenshot({ path: join(CAPTURAS, "fotos-grilla-360.png") });

  // En un campo de una línea, Fin es del cursor: no mueve el cuadro; Flecha abajo sí.
  await buscador.focus();
  const antes = await cuerpo.evaluate((el) => Math.round(el.scrollTop));
  await page.keyboard.press("End");
  expect(await cuerpo.evaluate((el) => Math.round(el.scrollTop))).toBe(antes);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => cuerpo.evaluate((el) => Math.round(el.scrollTop))).toBeGreaterThan(antes);

  // Carpeta: archivos ocultos y no fotos se descartan, la subcarpeta sugiere plato.
  const raiz = mkdtempSync(join(tmpdir(), "carpeta-fotos-"));
  mkdirSync(join(raiz, "Fotos", "Pizza Margarita"), { recursive: true });
  writeFileSync(join(raiz, "Fotos", "Pizza Margarita", "IMG_0001.png"), PNG);
  writeFileSync(join(raiz, "Fotos", "Pizza Margarita", ".DS_Store"), "x");
  writeFileSync(join(raiz, "Fotos", "notas.txt"), "no es foto");
  await modal.locator("input[type=file][webkitdirectory]").setInputFiles(join(raiz, "Fotos"));
  await expect(modal.getByRole("heading", { name: "Revisá las fotos antes de subir" })).toBeVisible();
  await expect(modal.getByText(/Se ignoraron 2 archivos|Se ignoró 1 archivo/)).toBeVisible();
  await expect(modal.getByText("Sugerida, revisala")).toBeVisible();
  await expect(modal.getByText("Va a: Pizza Margarita")).toBeVisible();
  await page.screenshot({ path: join(CAPTURAS, "fotos-carpeta-360.png") });
  await context.close();
});

test("cuadro de fotos en escritorio: barra ancha visible y controles pegados arriba", async ({ browser }) => {
  test.setTimeout(420_000);
  const { context, page } = await entrarACarta(browser, 1280, 640);
  const modal = await abrirFotos(page);
  await expect(modal.getByRole("button", { name: "Elegir carpeta" })).toBeVisible();
  await modal.locator("[data-modal-body]").evaluate((el) => el.scrollBy(0, 150));
  await expect(modal.getByRole("searchbox", { name: "Buscar producto por nombre o categoría" })).toBeInViewport();
  await page.screenshot({ path: join(CAPTURAS, "fotos-escritorio.png") });
  await context.close();
});

test("el agente relaciona las fotos en la revisión: sugiere, ofrece alternativas y respeta lo elegido a mano", async ({ browser }) => {
  test.setTimeout(420_000);
  const { context, page } = await entrarACarta(browser, 360, 800);
  const modal = await abrirFotos(page);
  await modal.locator("input[type=file][multiple]").setInputFiles([
    foto("Pizza Margarita.png"),
    foto("napolitana especial.png"),
    foto("foto-rara.png"),
    foto("IMG_0002.png"),
  ]);
  await expect(modal.getByRole("heading", { name: "Revisá las fotos antes de subir" })).toBeVisible();

  // Una elegida a mano antes de llamar al agente: no cuenta y no se pisa.
  await modal.getByLabel("Plato para IMG_0002.png", { exact: true }).selectOption({ label: "Volcán de Cacao · Postres" });
  const boton = modal.getByRole("button", { name: "Que el agente relacione las fotos (2)" });
  await expect(boton).toBeVisible();
  await page.screenshot({ path: join(CAPTURAS, "agente-antes-360.png") });
  await boton.click();

  await expect(modal.getByText(/El agente revisó 2 fotos/)).toBeVisible({ timeout: 60_000 });
  await expect(modal.getByText("Sugerida por IA, revisala")).toHaveCount(1);
  await expect(modal.getByText("Podría ser:")).toHaveCount(1);
  await expect(modal.getByText("Va a: Volcán de Cacao · Postres")).toBeVisible();
  await expect(modal.getByRole("button", { name: /Que el agente relacione/ })).toHaveCount(0);
  await page.screenshot({ path: join(CAPTURAS, "agente-resultado-360.png") });

  // La dudosa: un toque en una alternativa la deja elegida a mano (ya sin aviso).
  const alternativa = modal.getByRole("group", { name: /Platos posibles para foto-rara.png/ }).getByRole("button").first();
  const alto = await alternativa.evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(alto).toBeGreaterThanOrEqual(44);
  const nombre = (await alternativa.innerText()).trim();
  await alternativa.click();
  await expect(modal.getByText(`Va a: ${nombre}`).last()).toBeVisible();
  await expect(modal.getByText("Podría ser:")).toHaveCount(0);

  const desborde = await modal.evaluate((el) => Math.max(...[el, ...el.querySelectorAll(":scope > div")].map((n) => n.scrollWidth - n.clientWidth)));
  expect(desborde).toBeLessThanOrEqual(0);
  await page.screenshot({ path: join(CAPTURAS, "agente-dudosa-elegida-360.png") });
  await context.close();
});

test("la ruta del agente de fotos rechaza pedidos inválidos y exige sesión de admin", async ({ browser, request }) => {
  test.setTimeout(300_000);
  const sinSesion = await request.post("/api/admin/carta/fotos/sugerir", { data: { fotos: [] } });
  expect([401, 403]).toContain(sinSesion.status());

  await resetDemo(browser);
  const { context } = await loginAs(browser, "admin");
  const invalido = await context.request.post("/api/admin/carta/fotos/sugerir", { data: { fotos: [{ id: "a", nombre: "a.png", tipo: "image/png", datos: Buffer.from("no soy una imagen....").toString("base64") }] } });
  expect(invalido.status()).toBe(400);
  const ok = await context.request.post("/api/admin/carta/fotos/sugerir", { data: { fotos: [{ id: "a", nombre: "pizza margarita.png", tipo: "image/png", datos: PNG.toString("base64") }] } });
  expect(ok.status()).toBe(200);
  const cuerpo = (await ok.json()) as { simulado: boolean; sugerencias: Array<{ id: string; productoId: string | null }> };
  expect(cuerpo.simulado).toBe(true);
  expect(cuerpo.sugerencias[0].id).toBe("a");
  await context.close();
});

test("el enlace del PDF de la carta no cambia entre el servidor y el navegador", async ({ browser }) => {
  test.setTimeout(420_000);
  await resetDemo(browser);
  const { context, page } = await loginAs(browser, "admin");
  const avisos: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /hydrat/i.test(m.text())) avisos.push(m.text());
  });
  await mockCartaEstructurada(page);
  await page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS * 2, waitUntil: "domcontentloaded" });
  await abrirFotos(page);
  expect(avisos).toEqual([]);
  await context.close();
});
