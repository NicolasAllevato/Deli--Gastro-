/** Modelo propio del agente de fotos (el resto de los agentes sigue con su modelo; esa migración va aparte). */
export const MODELO_FOTOS_DEFECTO = "gpt-6-luna";

export const FOTOS_ACTIVO_KEY = "agente_fotos_activo";
export const FOTOS_MODELO_KEY = "agente_fotos_modelo";
export const FOTOS_TOPE_KEY = "agente_fotos_tope_usd";
/** Gasto del día: lo escribe solo el servidor ({ day, usd }), nunca el panel. */
export const FOTOS_USO_KEY = "agente_fotos_uso_diario";

export const FOTOS_TOPE_MIN = 0.05;
export const FOTOS_TOPE_MAX = 100;
export const FOTOS_TOPE_DEFECTO = 1;
export const FOTOS_MODELO_PATRON = /^[\w.:-]{1,60}$/;

export interface FotosSettings {
  active: boolean;
  model: string;
  capUsd: number;
}

/** Ajustes del agente de fotos en `global_config`; sin claves queda activo, con gpt-6-luna y tope de US$1 por día. */
export function fotosSettingsFrom(config: Record<string, unknown>): FotosSettings {
  const modelo = typeof config[FOTOS_MODELO_KEY] === "string" ? (config[FOTOS_MODELO_KEY] as string).trim() : "";
  const tope = config[FOTOS_TOPE_KEY];
  const n = tope === null || tope === undefined || tope === "" ? Number.NaN : Number(tope);
  return {
    active: config[FOTOS_ACTIVO_KEY] !== false,
    model: FOTOS_MODELO_PATRON.test(modelo) ? modelo : MODELO_FOTOS_DEFECTO,
    capUsd: Number.isFinite(n) ? Math.min(FOTOS_TOPE_MAX, Math.max(FOTOS_TOPE_MIN, n)) : FOTOS_TOPE_DEFECTO,
  };
}
