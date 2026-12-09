export type AppTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "app-theme";
export const DEFAULT_THEME: AppTheme = "dark";

const PORTAL_PATH =
  /^(\/|\/(cliente|repartidor|ingresar|registro|recuperar|restablecer|terminos|privacidad|cookies|eliminar-datos|cuenta-eliminada|aceptar-terminos)(\/.*)?)$/;

/**
 * Tema inicial cuando nadie eligió uno: la portada, el portal del cliente, la app del repartidor, el acceso y las páginas legales
 * arrancan claros (identidad La Gambeta); el admin sigue en oscuro.
 */
export function isPortalPath(pathname: string): boolean {
  return PORTAL_PATH.test(pathname);
}

/** El login compartido con el personal es oscuro, salvo cuando lo abre la app del repartidor (redirectTo=/repartidor). */
function isCourierLogin(pathname: string, search: string): boolean {
  return pathname === "/login" && (new URLSearchParams(search).get("redirectTo") ?? "").startsWith("/repartidor");
}

export function defaultThemeFor(pathname: string, search = ""): AppTheme {
  return isPortalPath(pathname) || isCourierLogin(pathname, search) ? "light" : DEFAULT_THEME;
}

/**
 * Script inline para `<head>`: aplica el tema guardado antes del primer paint (sin parpadeo).
 * Texto fijo, sin datos del usuario: es seguro inyectarlo con dangerouslySetInnerHTML.
 * Repite la regla de `defaultThemeFor` porque corre antes de que cargue el bundle (un test las mantiene iguales).
 */
export const themeInitScript = `(function(){var d="${DEFAULT_THEME}";try{if(${PORTAL_PATH}.test(location.pathname))d="light";if(location.pathname==="/login"&&(new URLSearchParams(location.search).get("redirectTo")||"").indexOf("/repartidor")===0)d="light";}catch(e){}try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");document.documentElement.dataset.theme=(t==="light"||t==="dark")?t:d;}catch(e){document.documentElement.dataset.theme=d;}})();`;
