/** Cómo se integran las sugerencias del agente a la revisión de fotos: reglas puras, sin DOM ni red. */
import type { MatchKind } from "../catalog/photo-match.ts";
import { MAX_FOTOS_PEDIDO, type TipoFoto } from "./limits.ts";
import type { Confianza, SugerenciaFoto } from "./parse.ts";

export interface AiNote {
  confianza: Confianza;
  motivo: string;
  /** Platos para elegir con un toque (hasta 3, sin el que ya está elegido). */
  alternativas: string[];
  /** El agente dejó el plato preseleccionado. */
  aplicada: boolean;
}

export interface AgentRow {
  key: string;
  productId: string | null;
  match: MatchKind;
  manual: boolean;
  ai?: AiNote;
}

/** Sin plato, repetidas o sugeridas por nombre de archivo (con dudas). Nunca un plato elegido a mano ni una coincidencia exacta. */
export function needsAgent(row: AgentRow): boolean {
  if (row.ai) return false;
  if (row.productId === null) return true;
  return !row.manual && row.match === "sugerida";
}

/**
 * Aplica una sugerencia a una fila. Con confianza alta o media deja el plato preseleccionado («sugerida por IA»);
 * con baja o ninguno no toca el plato y guarda las alternativas. Se vuelve a mirar la fila al aplicar: si la persona
 * eligió un plato mientras el agente trabajaba, esa elección se respeta.
 */
export function applySuggestion<R extends AgentRow>(row: R, s: SugerenciaFoto): R {
  if (row.ai) return row;
  if (row.productId !== null && (row.manual || row.match === "exacta" || row.match === "id")) return row;
  const confiable = s.productoId !== null && s.confianza !== "baja";
  const chosen = confiable ? s.productoId : null;
  const alternativas = [...new Set([...(s.productoId && !confiable ? [s.productoId] : []), ...s.alternativas])]
    .filter((id) => id !== (chosen ?? row.productId))
    .slice(0, 3);
  const ai: AiNote = { confianza: s.confianza, motivo: s.motivo, alternativas, aplicada: chosen !== null };
  return chosen !== null ? { ...row, productId: chosen, match: "ia", manual: false, ai } : { ...row, ai };
}

export const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

export interface FotoPedido {
  id: string;
  nombre: string;
  carpeta: string;
  tipo: TipoFoto;
  datos: string;
}

export interface RunDeps<R extends { key: string }> {
  prepare: (row: R) => Promise<FotoPedido>;
  send: (fotos: FotoPedido[]) => Promise<SugerenciaFoto[]>;
  apply: (sugerencias: SugerenciaFoto[]) => void;
  isCancelled: () => boolean;
  onProgress: (done: number, total: number) => void;
}

export interface RunOutcome {
  done: number;
  unreadable: number;
  cancelled: boolean;
  /** Mensaje si el agente falló; lo ya aplicado se conserva y el resto se sigue a mano. */
  error: string | null;
}

/** Manda las fotos de a 5, aplica cada respuesta apenas llega y se frena ante la cancelación o el primer error del servicio. */
export async function runAgent<R extends { key: string }>(rows: readonly R[], deps: RunDeps<R>): Promise<RunOutcome> {
  const total = rows.length;
  let done = 0;
  let unreadable = 0;
  deps.onProgress(0, total);
  for (const group of chunk(rows, MAX_FOTOS_PEDIDO)) {
    if (deps.isCancelled()) return { done, unreadable, cancelled: true, error: null };
    const prepared: FotoPedido[] = [];
    for (const row of group) {
      try {
        prepared.push(await deps.prepare(row));
      } catch {
        unreadable += 1;
      }
    }
    if (prepared.length > 0) {
      try {
        const sugerencias = await deps.send(prepared);
        if (deps.isCancelled()) return { done, unreadable, cancelled: true, error: null };
        deps.apply(sugerencias);
      } catch (err) {
        if (deps.isCancelled()) return { done, unreadable, cancelled: true, error: null };
        return { done, unreadable, cancelled: false, error: err instanceof Error ? err.message : "No se pudo consultar al agente de fotos." };
      }
    }
    done += group.length;
    deps.onProgress(done, total);
  }
  return { done, unreadable, cancelled: false, error: null };
}
