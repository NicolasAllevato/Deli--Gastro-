import { isDemoMode } from "../demo/mode.ts";

/**
 * D1 es la única base de datos de la app. La única excepción es el modo demo (`npm run demo`),
 * que corre contra una base en memoria y no tiene binding D1.
 */
export function usesD1(): boolean {
  return !isDemoMode();
}

/** Corre la versión D1, o la del modo demo (base en memoria) cuando no hay D1. */
export function demoOrD1<T, U>(demo: () => Promise<T>, d1: () => Promise<U>): Promise<T | U> {
  return usesD1() ? d1() : demo();
}
