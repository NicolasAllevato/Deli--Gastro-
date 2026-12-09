import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { defaultThemeFor, themeInitScript, type AppTheme } from "../src/lib/theme/themeConfig.ts";

const CASES: ReadonlyArray<readonly [string, string, AppTheme]> = [
  ["/", "", "light"],
  ["/cliente", "", "light"],
  ["/cliente/carrito", "", "light"],
  ["/ingresar", "?redirectTo=/cliente", "light"],
  ["/registro", "", "light"],
  ["/recuperar", "", "light"],
  ["/recuperar", "?para=cliente", "light"],
  ["/restablecer", "?token=x", "light"],
  ["/terminos", "", "light"],
  ["/privacidad", "", "light"],
  ["/cookies", "", "light"],
  ["/eliminar-datos", "", "light"],
  ["/cuenta-eliminada", "", "light"],
  ["/aceptar-terminos", "?next=/admin", "light"],
  ["/admin/pedidos", "", "dark"],
  ["/repartidor", "", "light"],
  ["/repartidor/historial", "", "light"],
  ["/repartidorx", "", "dark"],
  ["/login", "", "dark"],
  ["/login", "?redirectTo=%2Frepartidor", "light"],
  ["/login", "?redirectTo=%2Fadmin", "dark"],
  ["/clientela", "", "dark"],
  ["/terminos-x", "", "dark"],
];

function themeFromScript(pathname: string, search: string, saved: string | null): string {
  const html = { dataset: {} as Record<string, string> };
  runInNewContext(themeInitScript, {
    location: { pathname, search },
    localStorage: { getItem: () => saved },
    document: { documentElement: html },
    URLSearchParams,
  });
  return html.dataset.theme;
}

describe("tema predeterminado por pantalla", () => {
  for (const [pathname, search, expected] of CASES) {
    it(`${pathname}${search} -> ${expected}`, () => {
      assert.equal(defaultThemeFor(pathname, search), expected);
      assert.equal(themeFromScript(pathname, search, null), expected);
    });
  }

  it("lo guardado manda sobre el predeterminado", () => {
    assert.equal(themeFromScript("/cliente", "", "dark"), "dark");
    assert.equal(themeFromScript("/admin", "", "light"), "light");
  });

  it("un valor guardado inválido cae al predeterminado", () => {
    assert.equal(themeFromScript("/cliente", "", "azul"), "light");
  });
});
