export type AppTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "app-theme";
export const DEFAULT_THEME: AppTheme = "dark";

const PORTAL_PATH =
  /^(\/|\/(cliente|repartidor|ingresar|registro|recuperar|restablecer|terminos|privacidad|cookies|eliminar-datos|cuenta-eliminada|aceptar-terminos|login)(\/.*)?)$/;

/**
 * Tema inicial cuando nadie eligió uno: la portada, el portal del cliente, la app del repartidor, el acceso (incluido /login del personal) y las páginas legales
 * arrancan claros (identidad La Gambeta); el admin sigue en oscuro.
 */
export function isPortalPath(pathname: string): boolean {
  return PORTAL_PATH.test(pathname);
}

export function defaultThemeFor(pathname: string): AppTheme {
  return isPortalPath(pathname) ? "light" : DEFAULT_THEME;
}

/**
 * Script inline para `<head>`: aplica el tema guardado antes del primer paint (sin parpadeo).
 * Texto fijo, sin datos del usuario: es seguro inyectarlo con dangerouslySetInnerHTML.
 * Repite la regla de `defaultThemeFor` porque corre antes de que cargue el bundle (un test las mantiene iguales).
 */
export const themeInitScript = `(function(){var d="${DEFAULT_THEME}";try{if(${PORTAL_PATH}.test(location.pathname))d="light";}catch(e){}try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");document.documentElement.dataset.theme=(t==="light"||t==="dark")?t:d;}catch(e){document.documentElement.dataset.theme=d;}})();`;
