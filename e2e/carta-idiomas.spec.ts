import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addConsentCookie, COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

const TITULO = { es: "Nuestra carta", en: "Our menu", pt: "Nosso cardápio" } as const;
const URL_QR = "https://pedidos.la-gambeta.com/carta";

async function contextoAnonimo(browser: Browser, locale?: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(locale ? { locale } : {});
  await addConsentCookie(context);
  return { context, page: await context.newPage() };
}

async function abrirCarta(page: Page, query = ""): Promise<void> {
  await page.goto(`/carta${query}`, { timeout: COLD_ROUTE_TIMEOUT_MS });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
}

async function desborde(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}


/** El marco envuelve toda la hoja, los laterales llegan de esquina a esquina y el texto queda dentro de los márgenes. */
async function verificarMarco(page: Page, etiqueta: string): Promise<void> {
  const caja = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main.carta-pagina[data-l]:not([hidden])") ?? document.body;
    const visible = [...document.querySelectorAll<HTMLElement>("main.carta-pagina")].find((m) => getComputedStyle(m).display !== "none") ?? main;
    const box = (sel: string) => {
      const r = visible.querySelector(sel)?.getBoundingClientRect();
      return r ? { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height } : null;
    };
    const cajas = (sel: string) => [...visible.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; });
    return { hoja: box(".carta-pagina") ?? (() => { const r = visible.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; })(), arriba: box(".carta-marco__arriba"), abajo: box(".carta-marco__abajo"), izq: box(".carta-marco__lateral--izq"), der: box(".carta-marco__lateral--der"), secciones: cajas(".carta-seccion"), pie: box(".carta-pie") };
  });
  const { hoja, arriba, abajo, izq, der, secciones, pie } = caja;
  expect(arriba && abajo && izq && der && pie, `piezas del marco ${etiqueta}`).toBeTruthy();
  if (!arriba || !abajo || !izq || !der || !pie) return;
  expect(Math.abs(arriba.w - hoja.w), `arriba al 100 % ${etiqueta}`).toBeLessThanOrEqual(1);
  expect(Math.abs(abajo.w - hoja.w), `abajo al 100 % ${etiqueta}`).toBeLessThanOrEqual(1);
  expect(Math.abs(arriba.y - hoja.y), `arriba pegado al borde ${etiqueta}`).toBeLessThanOrEqual(1);
  expect(Math.abs(abajo.y + abajo.h - (hoja.y + hoja.h)), `abajo pegado al borde ${etiqueta}`).toBeLessThanOrEqual(1);
  for (const lateral of [izq, der]) {
    expect(Math.abs(lateral.y - (arriba.y + arriba.h - 1)), `lateral empieza en la esquina de arriba ${etiqueta}`).toBeLessThanOrEqual(1);
    expect(Math.abs(lateral.y + lateral.h - (abajo.y + 1)), `lateral termina en la esquina de abajo ${etiqueta}`).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(izq.x - hoja.x - (hoja.w * 20) / 853), `lateral izquierdo alineado ${etiqueta}`).toBeLessThanOrEqual(1);
  expect(Math.abs(der.x - hoja.x - (hoja.w * 812) / 853), `lateral derecho alineado ${etiqueta}`).toBeLessThanOrEqual(1);
  const minX = hoja.x + hoja.w * 0.07;
  for (const sec of secciones) {
    expect(sec.x, `texto dentro del margen izquierdo ${etiqueta}`).toBeGreaterThanOrEqual(minX);
    expect(sec.x + sec.w, `texto dentro del margen derecho ${etiqueta}`).toBeLessThanOrEqual(hoja.x + hoja.w - hoja.w * 0.07);
    expect(sec.y, `texto debajo de las esquinas de arriba ${etiqueta}`).toBeGreaterThanOrEqual(arriba.y + arriba.h);
  }
  expect(pie.y + pie.h, `el contenido termina antes de las esquinas de abajo ${etiqueta}`).toBeLessThanOrEqual(abajo.y + abajo.h * 0.4);
}

test.describe("carta web con idiomas", () => {
  test.beforeAll(async ({ browser }) => resetDemo(browser));
  test.afterAll(async ({ browser }) => resetDemo(browser));

  test("la carta no muestra el aviso de cookies y el resto de la app sí", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const context = await browser.newContext();
    const page = await context.newPage();
    const aviso = page.getByRole("region", { name: "Preferencias de cookies" });
    try {
      await page.goto("/login", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(aviso).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await abrirCarta(page);
      await page.getByRole("link", { name: "English" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.en);
      await expect(aviso).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("anónimo ve la carta en español y cambia a English y Português sin recargar", async ({ browser }) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await contextoAnonimo(browser, "es-AR");
    try {
      await abrirCarta(page);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.es);
      await expect(page.getByText(/Precios vigentes al/)).toBeVisible();
      await expect(page.getByText("Prices in Argentine pesos (ARS)")).toBeHidden();
      await expect(page.getByRole("link", { name: "Descargar PDF" })).toHaveAttribute("href", "/api/public/carta.pdf?lang=es&descargar=1");
      await expect(page.getByRole("link", { name: "Español" })).toHaveAttribute("aria-current", "true");
      await expect(page.getByText("$").first()).toBeVisible();

      await page.evaluate(() => Object.assign(window, { __sinRecarga: true }));
      await page.getByRole("link", { name: "English" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.en);
      await expect(page.getByText("Prices in Argentine pesos (ARS)")).toBeVisible();
      await expect(page.getByRole("link", { name: "Download PDF" })).toHaveAttribute("href", "/api/public/carta.pdf?lang=en&descargar=1");
      await expect(page.getByRole("link", { name: "English" })).toHaveAttribute("aria-current", "true");
      await expect(page).toHaveURL(/\?lang=en$/);
      await expect(page.locator(".carta-web")).toHaveAttribute("lang", "en");
      await expect(page.getByText("Drinks", { exact: true }).first()).toBeVisible();

      await page.getByRole("link", { name: "Português" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.pt);
      await expect(page.getByText("Preços em pesos argentinos (ARS)")).toBeVisible();
      await expect(page.getByRole("link", { name: "Baixar PDF" })).toHaveAttribute("href", "/api/public/carta.pdf?lang=pt&descargar=1");
      await expect(page.getByText("Sobremesas", { exact: true }).first()).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { __sinRecarga?: boolean }).__sinRecarga)).toBe(true);

      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.pt);
    } finally {
      await context.close();
    }
  });

  test("el idioma del navegador y ?lang= definen el inicial; lo que no tiene traducción queda en español", async ({ browser }) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    for (const [locale, esperado] of [["pt-BR", TITULO.pt], ["en-US", TITULO.en], ["fr-FR", TITULO.es]] as const) {
      const { context, page } = await contextoAnonimo(browser, locale);
      try {
        await abrirCarta(page);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(esperado);
      } finally {
        await context.close();
      }
    }
    const { context, page } = await contextoAnonimo(browser, "es-AR");
    try {
      await abrirCarta(page, "?lang=en");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.en);
      await expect(page.getByRole("link", { name: "English" })).toHaveAttribute("aria-current", "true");
      await expect(page.locator("main[data-l=\"en\"]").getByText("Hamburguesa Clásica")).toBeVisible();
      await abrirCarta(page, "?lang=xx");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.es);
    } finally {
      await context.close();
    }
  });

  test("recuerda el idioma elegido en la próxima visita", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await contextoAnonimo(browser, "es-AR");
    try {
      await abrirCarta(page);
      await page.getByRole("link", { name: "Português" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.pt);
      await page.goto("/carta");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.pt);
    } finally {
      await context.close();
    }
  });

  test("/carta.pdf termina en /carta y con ?descargar=1 sigue dando el PDF", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await contextoAnonimo(browser, "es-AR");
    try {
      const sinSeguir = await context.request.get("/carta.pdf", { maxRedirects: 0, timeout: COLD_ROUTE_TIMEOUT_MS });
      expect(sinSeguir.status()).toBe(307);
      expect(sinSeguir.headers().location).toBe("/carta");
      await page.goto("/carta.pdf", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page).toHaveURL(/\/carta$/);
      const pdf = await context.request.get("/carta.pdf?descargar=1", { timeout: COLD_ROUTE_TIMEOUT_MS });
      expect(pdf.status()).toBe(200);
      expect(pdf.headers()["content-type"]).toContain("application/pdf");
    } finally {
      await context.close();
    }
  });

  test("el PDF sale en el idioma pedido, con su nombre de archivo, y la caché varía por query", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const { context } = await contextoAnonimo(browser, "es-AR");
    try {
      const pedir = (query: string) => context.request.get(`/api/public/carta.pdf${query}`, { timeout: COLD_ROUTE_TIMEOUT_MS });
      const cuerpos = new Map<string, string>();
      for (const [query, archivo] of [["", "carta-la-gambeta.pdf"], ["?lang=es", "carta-la-gambeta.pdf"], ["?lang=en", "carta-la-gambeta-en.pdf"], ["?lang=pt&descargar=1", "carta-la-gambeta-pt.pdf"]] as const) {
        const r = await pedir(query);
        expect(r.status(), query).toBe(200);
        expect(r.headers()["content-type"]).toContain("application/pdf");
        expect(r.headers()["content-disposition"]).toContain(archivo);
        expect(r.headers()["cache-control"]).toContain("s-maxage");
        const texto = (await r.body()).toString("latin1");
        expect(texto.startsWith("%PDF-1.4")).toBe(true);
        cuerpos.set(query, texto);
      }
      expect(cuerpos.get("?lang=en")).toContain("Argentine");
      expect(cuerpos.get("?lang=pt&descargar=1")).toContain("argentinos");
      expect(cuerpos.get("?lang=en")).not.toBe(cuerpos.get("?lang=es"));
      expect(cuerpos.get("")?.replace(/\d+\/\d+\/\d+/g, "")).toBe(cuerpos.get("?lang=es")?.replace(/\d+\/\d+\/\d+/g, ""));
      expect(((await pedir("?lang=xx")).headers()["content-disposition"])).toContain("carta-la-gambeta.pdf");
      const web = await context.request.get("/carta.pdf?descargar=1&lang=en", { timeout: COLD_ROUTE_TIMEOUT_MS });
      expect(web.status()).toBe(200);
      expect(web.headers()["content-disposition"]).toContain("carta-la-gambeta-en.pdf");
    } finally {
      await context.close();
    }
  });

  test("sin JavaScript se ve en español y los botones de idioma son enlaces", async ({ browser }) => {
    test.setTimeout(3 * COLD_ROUTE_TIMEOUT_MS);
    const context = await browser.newContext({ javaScriptEnabled: false, locale: "pt-BR" });
    const page = await context.newPage();
    try {
      await page.goto("/carta", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.es);
      await expect(page.getByRole("link", { name: "English" })).toHaveAttribute("href", "?lang=en");
      await page.getByRole("link", { name: "English" }).click();
      await expect(page).toHaveURL(/\?lang=en$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.en);
    } finally {
      await context.close();
    }
  });

  test("entra en 320 px sin desborde y deja capturas a 320, 390 y escritorio", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const { context, page } = await contextoAnonimo(browser, "es-AR");
    try {
      for (const [lang, ancho, alto] of [["es", 320, 700], ["en", 320, 700], ["pt", 320, 700], ["es", 390, 800], ["en", 390, 800], ["pt", 390, 800], ["es", 1280, 900], ["en", 1280, 900], ["pt", 1280, 900]] as const) {
        await page.setViewportSize({ width: ancho, height: alto });
        await abrirCarta(page, `?lang=${lang}`);
        expect(await desborde(page), `desborde ${lang} ${ancho}`).toBeLessThanOrEqual(0);
        await verificarMarco(page, `${lang} ${ancho}`);
        const botones = page.getByRole("navigation").getByRole("link");
        for (const caja of await botones.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(caja).toBeGreaterThanOrEqual(44);
        await page.screenshot({ path: info.outputPath(`carta-${lang}-${ancho}.png`), fullPage: true });
      }
    } finally {
      await context.close();
    }
  });

  test("el admin edita una traducción, guarda y la carta la muestra; el QR de la carta se ve", async ({ browser }, info) => {
    test.setTimeout(8 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    const { context, page: anonimo } = await contextoAnonimo(browser, "es-AR");
    try {
      await admin.page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const toggleIdiomas = admin.page.getByRole("button", { name: /Idiomas de la carta/ });
      await expect(toggleIdiomas).toHaveAttribute("aria-expanded", "false", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(admin.page.getByText(/\d+ sin traducir de \d+/)).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toHaveCount(0);
      await toggleIdiomas.click();
      await expect(toggleIdiomas).toHaveAttribute("aria-expanded", "true");
      const campo = admin.page.getByLabel("English: Hamburguesa Clásica");
      await expect(campo).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await campo.fill("Classic burger");
      await admin.page.getByLabel("Português: Hamburguesa Clásica").fill("Hambúrguer clássico");
      const guardado = admin.page.waitForResponse((r) => r.url().endsWith("/api/admin/carta/traducciones") && r.request().method() === "PUT");
      await admin.page.getByRole("button", { name: "Guardar traducciones" }).click();
      expect((await guardado).status()).toBe(200);
      await expect(admin.page.getByText("Traducciones guardadas")).toBeVisible();

      await abrirCarta(anonimo, "?lang=en");
      await expect(anonimo.getByText("Classic burger").first()).toBeVisible();
      await abrirCarta(anonimo, "?lang=pt");
      await expect(anonimo.getByText("Hambúrguer clássico").first()).toBeVisible();

      const filtro = admin.page.getByLabel("Solo sin traducir");
      await filtro.check();
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toBeHidden();

      const img = admin.page.getByRole("img", { name: "Código QR de la carta" });
      await expect(img).toBeVisible();
      await expect(img).toHaveAttribute("data-qr-contenido", URL_QR);
      await expect(admin.page.getByText(URL_QR)).toBeVisible();
      await expect(admin.page.getByRole("link", { name: "Abrir carta" })).toHaveAttribute("href", URL_QR);

      const [png] = await Promise.all([admin.page.waitForEvent("download"), admin.page.getByRole("link", { name: "Descargar QR (PNG)" }).click()]);
      const bytes = readFileSync(await png.path());
      expect(bytes.subarray(1, 4).toString()).toBe("PNG");
      expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(1024);
      expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(1024);
      const [svg] = await Promise.all([admin.page.waitForEvent("download"), admin.page.getByRole("link", { name: "Descargar QR (SVG)" }).click()]);
      expect(readFileSync(await svg.path(), "utf8").startsWith("<svg")).toBe(true);
      await filtro.uncheck();
      await admin.page.getByRole("heading", { name: "Idiomas de la carta" }).scrollIntoViewIfNeeded();
      await admin.page.screenshot({ path: info.outputPath("admin-idiomas-escritorio.png") });

      await admin.page.setViewportSize({ width: 320, height: 720 });
      await admin.page.getByRole("heading", { name: "Idiomas de la carta" }).scrollIntoViewIfNeeded();
      await admin.page.screenshot({ path: info.outputPath("admin-idiomas-320.png") });
      await admin.page.getByRole("heading", { name: "QR de la carta" }).scrollIntoViewIfNeeded();
      await admin.page.screenshot({ path: info.outputPath("admin-qr-320.png") });
      expect(await desborde(admin.page)).toBeLessThanOrEqual(0);
    } finally {
      await Promise.all([admin.context.close(), context.close()]);
    }
  });
  test("admin: secciones plegadas, contraer/expandir todo y bloque de la carta contraíble", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    try {
      await admin.page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS });
      const agregar = admin.page.getByRole("button", { name: "Agregar sección" });
      await expect(agregar).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      const preexistentes = await admin.page.locator("article[aria-label^='Sección ']").count();
      await agregar.click();
      await agregar.click();
      const tarjetas = admin.page.locator("article[aria-label^='Sección ']");
      await expect(tarjetas).toHaveCount(preexistentes + 2);
      const toggles = admin.page.locator("article[aria-label^='Sección '] button[aria-controls$='-cuerpo']");
      await expect(toggles.nth(preexistentes)).toHaveAttribute("aria-expanded", "true");
      await expect(toggles.nth(preexistentes + 1)).toHaveAttribute("aria-expanded", "true");
      for (let i = 0; i < preexistentes; i++) await expect(toggles.nth(i)).toHaveAttribute("aria-expanded", "false");

      const expandir = admin.page.getByRole("button", { name: "Expandir todo" });
      if (await expandir.count()) await expandir.click();
      for (let i = 0; i < preexistentes + 2; i++) await expect(toggles.nth(i)).toHaveAttribute("aria-expanded", "true");
      await admin.page.getByRole("button", { name: "Contraer todo" }).click();
      for (let i = 0; i < preexistentes + 2; i++) await expect(toggles.nth(i)).toHaveAttribute("aria-expanded", "false");
      await expandir.click();
      for (let i = 0; i < preexistentes + 2; i++) await expect(toggles.nth(i)).toHaveAttribute("aria-expanded", "true");
      await admin.page.getByRole("button", { name: "Contraer todo" }).click();
      await expect(admin.page.getByRole("button", { name: "Expandir todo" })).toBeVisible();
      await admin.page.screenshot({ path: info.outputPath("admin-carta-plegado.png") });

      await toggles.nth(preexistentes).click();
      await admin.page.getByLabel("Título").last().fill("");
      await admin.page.getByRole("button", { name: "Guardar carta" }).click();
      await expect(admin.page.getByText("Completá el título de cada sección")).toBeVisible();
      await expect(toggles.nth(preexistentes + 1)).toHaveAttribute("aria-expanded", "false");

      const bloque = admin.page.getByRole("button", { name: "Contraer carta" });
      await bloque.click();
      await expect(admin.page.getByRole("button", { name: "Expandir carta" })).toHaveAttribute("aria-expanded", "false");
      await expect(admin.page.getByRole("button", { name: "Agregar sección" })).toBeHidden();
      await expect(admin.page.getByRole("button", { name: "Guardar carta" })).toBeVisible();
      await expect(admin.page.getByRole("img", { name: "Código QR de la carta" })).toBeVisible();
    } finally {
      await admin.context.close();
    }
  });

  test("admin: el buscador de idiomas ignora tildes y mayúsculas, se combina con «Solo sin traducir» y no suelta la fila al editar", async ({ browser }, info) => {
    test.setTimeout(4 * COLD_ROUTE_TIMEOUT_MS);
    const admin = await loginAs(browser, "admin");
    try {
      await admin.page.goto("/admin/carta", { timeout: COLD_ROUTE_TIMEOUT_MS });
      await admin.page.getByRole("button", { name: /Idiomas de la carta/ }).click({ timeout: COLD_ROUTE_TIMEOUT_MS });
      const buscador = admin.page.getByRole("searchbox", { name: "Buscar producto" });
      await expect(buscador).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      const todos = await admin.page.getByRole("list", { name: "Textos de la carta" }).getByRole("listitem").count();
      await buscador.fill("HAMBURGUESA CLASICA");
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toBeVisible();
      const filas = admin.page.getByRole("list", { name: "Textos de la carta" }).getByRole("listitem");
      expect(await filas.count()).toBeLessThan(todos);
      await expect(admin.page.getByText(/\d+ de \d+ texto\(s\)/)).toBeVisible();

      await admin.page.getByLabel("English: Hamburguesa Clásica").fill("");
      await admin.page.getByLabel("English: Hamburguesa Clásica").pressSequentially("Burger");
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toHaveValue("Burger");

      await buscador.fill("zzzz");
      await expect(admin.page.getByText("Sin resultados para «zzzz»")).toBeVisible();
      await buscador.fill("");
      await expect(filas).toHaveCount(todos);
      await buscador.fill("a");
      const soloBusqueda = await filas.count();
      await admin.page.getByLabel("Solo sin traducir").check();
      expect(await filas.count()).toBeLessThan(soloBusqueda);
      await admin.page.getByLabel("Solo sin traducir").uncheck();
      await buscador.fill("clasica");
      await admin.page.getByRole("button", { name: /Idiomas de la carta/ }).click();
      await admin.page.getByRole("button", { name: /Idiomas de la carta/ }).click();
      await expect(admin.page.getByLabel("English: Hamburguesa Clásica")).toHaveValue("Burger");
      await expect(admin.page.getByRole("status").filter({ hasText: "Cambios sin guardar" })).toBeVisible();
      await admin.page.screenshot({ path: info.outputPath("admin-idiomas-busqueda.png") });
    } finally {
      await admin.context.close();
    }
  });
});
