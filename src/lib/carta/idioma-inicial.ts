import { esIdioma, type Idioma } from "./traducciones.ts";

/** Idioma que sugiere el navegador: el primero de su lista que sea inglés, portugués o español; si no, español. */
export function idiomaDelNavegador(languages: readonly string[]): Idioma {
  for (const raw of languages) {
    const base = raw.toLowerCase().split("-")[0];
    if (base === "en" || base === "pt" || base === "es") return base;
  }
  return "es";
}

/** Prioridad: ?lang válido > el que se eligió antes > el del navegador. */
export function resolverIdioma(fuentes: { param: string | null; guardado: string | null; navegador: readonly string[] }): Idioma {
  if (esIdioma(fuentes.param)) return fuentes.param;
  if (esIdioma(fuentes.guardado)) return fuentes.guardado;
  return idiomaDelNavegador(fuentes.navegador);
}
