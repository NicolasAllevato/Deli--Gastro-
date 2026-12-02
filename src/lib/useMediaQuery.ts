"use client";

import { useSyncExternalStore } from "react";

/**
 * Suscribe un componente a una media query. `serverValue` es lo que se asume al renderizar en el servidor
 * (antes de hidratar), para que el HTML inicial no cambie el comportamiento de escritorio.
 */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}
