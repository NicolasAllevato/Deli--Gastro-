import { test, expect } from "@playwright/test";
import { loginAs } from "./helpers";

// El repartidor usa la app web instalable (PWA). El portal no ofrece la APK, pero el archivo sigue servido,
// y el manifest propio y el aviso de instalación no rompen la página.
test.use({
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
});

test("el portal del repartidor carga con el manifest de la PWA y sin promocionar la APK", async ({ browser, request }) => {
  const repartidor = await loginAs(browser, "repartidor");
  try {
    await repartidor.page.goto("/repartidor");
    await expect(repartidor.page.getByRole("heading", { name: "Mis entregas" })).toBeVisible();
    await expect(repartidor.page.getByRole("link", { name: /Descargar app para Android/ })).toHaveCount(0);
    await expect(repartidor.page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest-repartidor.webmanifest");

    const manifest = await request.get("/manifest-repartidor.webmanifest");
    expect(manifest.status()).toBe(200);
    const json = (await manifest.json()) as { start_url: string; display: string };
    expect(json.start_url).toBe("/repartidor");
    expect(json.display).toBe("standalone");

    const apk = await request.head("/descargas/dely-repartidor.apk");
    expect(apk.status()).toBe(200);
  } finally {
    await repartidor.context.close();
  }
});
