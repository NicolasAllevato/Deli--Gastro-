"use client";

import { createContext, useContext, type ReactNode } from "react";

/** Clases de fuentes del portal activo; `null` fuera de él. Sirve a lo que se monta en `document.body` (modales). */
const PortalContext = createContext<string | null>(null);

export function PortalProvider({ fontClasses, children }: { fontClasses: string; children: ReactNode }) {
  return <PortalContext.Provider value={fontClasses}>{children}</PortalContext.Provider>;
}

export function usePortalFontClasses(): string | null {
  return useContext(PortalContext);
}
