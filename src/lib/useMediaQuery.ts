"use client";

import { useSyncExternalStore } from "react";

/** Suscripción y lectura de una media query (lógica pura, sin React; el hook las usa). */
export function mediaQueryStore(query: string, matchMedia: (q: string) => MediaQueryList) {
  return {
    subscribe(onChange: () => void): () => void {
      const mql = matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    getSnapshot(): boolean {
      return matchMedia(query).matches;
    },
  };
}

/**
 * Suscribe un componente a una media query. `serverValue` es lo que se asume al renderizar en el servidor
 * (antes de hidratar), para que el HTML inicial no cambie el comportamiento de escritorio.
 */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  const store = mediaQueryStore(query, (q) => window.matchMedia(q));
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => serverValue);
}
