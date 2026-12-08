export type AppTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "app-theme";
export const DEFAULT_THEME: AppTheme = "dark";

const PORTAL_PATH = /^\/(cliente(\/|$)|ingresar(\/|$)|registro(\/|$))/;
const PORTAL_AUTH_PATH = /^\/(recuperar|restablecer)(\/|$)/;
const PORTAL_AUTH_QUERY = /[?&]para=cliente(&|$)/;

/**
 * Tema inicial cuando nadie eligió uno: el portal del cliente arranca claro (identidad La Gambeta);
 * el admin, el repartidor y el personal siguen en oscuro.
 */
export function defaultThemeFor(pathname: string, search: string): AppTheme {
  const isPortal = PORTAL_PATH.test(pathname) || (PORTAL_AUTH_PATH.test(pathname) && PORTAL_AUTH_QUERY.test(search));
  return isPortal ? "light" : DEFAULT_THEME;
}

/**
 * Script inline para `<head>`: aplica el tema guardado antes del primer paint (sin parpadeo).
 * Texto fijo, sin datos del usuario: es seguro inyectarlo con dangerouslySetInnerHTML.
 * Repite la regla de `defaultThemeFor` porque corre antes de que cargue el bundle (un test las mantiene iguales).
 */
export const themeInitScript = `(function(){var d="${DEFAULT_THEME}";try{var p=location.pathname,q=location.search;if(${PORTAL_PATH}.test(p)||(${PORTAL_AUTH_PATH}.test(p)&&${PORTAL_AUTH_QUERY}.test(q)))d="light";}catch(e){}try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");document.documentElement.dataset.theme=(t==="light"||t==="dark")?t:d;}catch(e){document.documentElement.dataset.theme=d;}})();`;
