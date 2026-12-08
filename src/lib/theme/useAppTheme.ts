"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { readConsentFromCookieHeader } from "@/lib/consent/consentCore";
import { DEFAULT_THEME, THEME_STORAGE_KEY, defaultThemeFor, type AppTheme } from "./themeConfig";

export type { AppTheme };

const EVENT = "app-theme-change";

/** Tema elegido sin consentimiento de preferencias: vive solo en memoria (esta pestaña). */
let sessionTheme: AppTheme | null = null;

/** Lee el tema guardado. Sin guardado (o sin almacenamiento) usa el predeterminado de la pantalla actual. */
export function readTheme(): AppTheme {
  if (sessionTheme) return sessionTheme;
  const fallback = defaultThemeFor(window.location.pathname, window.location.search);
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : fallback;
  } catch {
    return fallback;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Tema de toda la app: se refleja en `<html data-theme>` y se persiste en localStorage. */
export function useAppTheme(): [AppTheme, (next: AppTheme) => void] {
  const theme = useSyncExternalStore(subscribe, readTheme, (): AppTheme => DEFAULT_THEME);

  // Se lee de nuevo en vez de usar `theme`: durante la hidratación `theme` es el del servidor (oscuro) y
  // pisaría el claro del portal.
  useEffect(() => {
    document.documentElement.dataset.theme = readTheme();
  }, [theme]);

  const setTheme = useCallback((next: AppTheme) => {
    // Recordar el tema es una cookie de "preferencias": sin ese consentimiento solo dura esta pestaña.
    if (readConsentFromCookieHeader(document.cookie)?.preferences) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        /* sin almacenamiento el cambio dura solo esta pestaña */
      }
    } else {
      sessionTheme = next;
    }
    document.documentElement.dataset.theme = next;
    window.dispatchEvent(new Event(EVENT));
  }, []);

  return [theme, setTheme];
}
