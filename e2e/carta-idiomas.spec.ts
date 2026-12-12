import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addConsentCookie, COLD_ROUTE_TIMEOUT_MS, loginAs, resetDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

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
      await expect(page.getByRole("link", { name: "Ver PDF" })).toHaveAttribute("href", "/api/public/carta.pdf");
      await expect(page.getByRole("link", { name: "Español" })).toHaveAttribute("aria-current", "true");
      await expect(page.getByText("$").first()).toBeVisible();

      await page.evaluate(() => Object.assign(window, { __sinRecarga: true }));
      await page.getByRole("link", { name: "English" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.en);
      await expect(page.getByText("Prices in Argentine pesos (ARS)")).toBeVisible();
      await expect(page.getByRole("link", { name: "English" })).toHaveAttribute("aria-current", "true");
      await expect(page).toHaveURL(/\?lang=en$/);
      await expect(page.locator(".carta-web")).toHaveAttribute("lang", "en");
      await expect(page.getByText("Drinks", { exact: true }).first()).toBeVisible();

      await page.getByRole("link", { name: "Português" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO.pt);
      await expect(page.getByText("Preços em pesos argentinos (ARS)")).toBeVisible();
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
      const campo = admin.page.getByLabel("English: Hamburguesa Clásica");
      await expect(campo).toBeVisible({ timeout: COLD_ROUTE_TIMEOUT_MS });
      await expect(admin.page.getByText(/\d+ sin traducir de \d+/)).toBeVisible();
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
});
