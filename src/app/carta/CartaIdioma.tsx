"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { resolverIdioma } from "@/lib/carta/idioma-inicial";
import { TEXTOS_UI } from "@/lib/carta/textos-ui";
import { IDIOMAS, type Idioma } from "@/lib/carta/traducciones";

const STORAGE_KEY = "carta-idioma";

const oyentes = new Set<() => void>();
let elegido: Idioma | null = null;

function guardado(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function leerPreferencia(): Idioma {
  const param = new URLSearchParams(window.location.search).get("lang");
  return resolverIdioma({ param, guardado: guardado(), navegador: navigator.languages?.length ? navigator.languages : [navigator.language] });
}

function suscribir(avisar: () => void): () => void {
  oyentes.add(avisar);
  return () => oyentes.delete(avisar);
}

function instantanea(): Idioma {
  elegido ??= leerPreferencia();
  return elegido;
}

function elegir(idioma: Idioma): void {
  elegido = idioma;
  try {
    localStorage.setItem(STORAGE_KEY, idioma);
  } catch {
    // Sin almacenamiento (modo privado): el idioma vale solo para esta visita.
  }
  const url = new URL(window.location.href);
  url.searchParams.set("lang", idioma);
  window.history.replaceState(window.history.state, "", url);
  oyentes.forEach((avisar) => avisar());
}

interface Props {
  /** Idioma con el que el servidor armó la página (?lang válido o español). */
  inicial: Idioma;
  children: ReactNode;
}

/**
 * Contenedor de la carta y selector de idioma. La página trae los tres idiomas en el mismo HTML y acá solo se cambia
 * `data-lang`: el cambio es instantáneo. Sin JavaScript, los botones son enlaces `?lang=xx` que el servidor resuelve.
 */
export function CartaIdioma({ inicial, children }: Props) {
  const idioma = useSyncExternalStore(suscribir, instantanea, () => inicial);
  return (
    <div className="carta-web" data-lang={idioma} lang={idioma}>
      <nav className="carta-selector" aria-label={TEXTOS_UI[idioma].selector}>
        {IDIOMAS.map((id) => (
          <a
            key={id}
            href={`?lang=${id}`}
            lang={id}
            aria-current={id === idioma ? "true" : undefined}
            className="carta-selector__opcion"
            onClick={(e) => {
              e.preventDefault();
              elegir(id);
            }}
          >
            {TEXTOS_UI[id].nombreIdioma}
          </a>
        ))}
      </nav>
      {children}
    </div>
  );
}
