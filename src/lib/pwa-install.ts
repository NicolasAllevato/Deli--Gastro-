/**
 * Lógica pura del aviso "Instalar app" del portal del repartidor (sin DOM, probada con node:test).
 * Android/Chrome instala con el evento `beforeinstallprompt`; iOS no tiene prompt y se explica
 * "Compartir → Agregar a inicio". Nada se muestra si ya está instalada o dentro de la APK Capacitor.
 */

export type InstallPlatform = "ios" | "android" | "other";

/** Qué mostrar: el botón nativo de instalación, las instrucciones de iOS, o nada. */
export type InstallBanner = "hidden" | "prompt" | "ios";

export const INSTALL_SNOOZE_KEY = "courier-install-snooze-until";
/** Días que el aviso queda oculto después de "Ahora no". */
export const INSTALL_SNOOZE_DAYS = 7;

/** Donde el script temprano deja el evento `beforeinstallprompt` para que el aviso lo recoja al montar. */
export const INSTALL_PROMPT_GLOBAL = "__courierInstallPrompt";

/** Texto fijo (sin datos del usuario) para inyectar inline en el layout del repartidor. */
export const INSTALL_PROMPT_CAPTURE_SCRIPT = `window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.${INSTALL_PROMPT_GLOBAL}=e;window.dispatchEvent(new Event("courier-install-ready"));});`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** iPadOS 13+ se presenta como "Macintosh": se distingue por la pantalla táctil. */
export function detectPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/macintosh/i.test(userAgent) && maxTouchPoints > 1) return "ios";
  if (/android/i.test(userAgent)) return "android";
  return "other";
}

/**
 * Navegadores incrustados (Facebook, Instagram, etc.) no tienen "Agregar a inicio":
 * hay que abrir el link en Safari. Los demás navegadores de iOS (Safari, Chrome, Edge) sí lo tienen.
 */
export function isIosInAppBrowser(userAgent: string): boolean {
  return /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Twitter|Snapchat|TikTok/i.test(userAgent);
}

export interface StandaloneSignals {
  /** `matchMedia("(display-mode: standalone)").matches` (o fullscreen / minimal-ui). */
  displayModeStandalone: boolean;
  /** `navigator.standalone` (solo iOS Safari). */
  navigatorStandalone: boolean | undefined;
}

export const isStandalone = (s: StandaloneSignals): boolean => s.displayModeStandalone || s.navigatorStandalone === true;

/** Momento (ms) hasta el que el aviso queda oculto. */
export const snoozeUntil = (now: number, days = INSTALL_SNOOZE_DAYS): number => now + days * DAY_MS;

/** `raw` es lo guardado en localStorage: cualquier cosa que no sea un número futuro no pospone. */
export function isSnoozed(raw: string | null | undefined, now: number): boolean {
  if (!raw) return false;
  const until = Number(raw);
  return Number.isFinite(until) && until > now;
}

export interface BannerInput {
  platform: InstallPlatform;
  standalone: boolean;
  /** Dentro de la app Android (Capacitor). */
  native: boolean;
  snoozed: boolean;
  /** Chrome ya entregó `beforeinstallprompt`. */
  hasInstallPrompt: boolean;
  /** Navegador incrustado de iOS: no se puede instalar desde ahí. */
  iosInApp: boolean;
}

export function decideInstallBanner(i: BannerInput): InstallBanner {
  if (i.native || i.standalone || i.snoozed) return "hidden";
  if (i.platform === "ios") return i.iosInApp ? "hidden" : "ios";
  if (i.hasInstallPrompt) return "prompt";
  return "hidden";
}
