"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { prepararFoto, pedirSugerencias } from "@/lib/agente-fotos/client";
import { folderHint } from "@/lib/catalog/photo-folder";
import { needsAgent, runAgent } from "@/lib/agente-fotos/review";
import type { SugerenciaFoto } from "@/lib/agente-fotos/parse";
import type { ReviewRow } from "./usePhotoReview";

export interface AgentProgress {
  running: boolean;
  done: number;
  total: number;
  /** Mensaje final (error, cancelación o aviso de fotos que no se pudieron leer); null si todo salió bien. */
  message: string | null;
}

const IDLE: AgentProgress = { running: false, done: 0, total: 0, message: null };

/** Manda a revisar al agente las fotos que lo necesitan, de a 5, con progreso y cancelación. Nunca sube ni asigna por su cuenta. */
export function usePhotoAgent(rows: readonly ReviewRow[], apply: (s: readonly SugerenciaFoto[]) => void) {
  const [progress, setProgress] = useState<AgentProgress>(IDLE);
  const abort = useRef<AbortController | null>(null);
  const pending = rows.filter(needsAgent);

  useEffect(() => () => abort.current?.abort(), []);

  const run = useCallback(async () => {
    const targets = rows.filter(needsAgent);
    if (targets.length === 0 || abort.current) return;
    const ctl = new AbortController();
    abort.current = ctl;
    const outcome = await runAgent(targets, {
      prepare: (row) => prepararFoto(row.key, row.file, folderHint(row.file.webkitRelativePath)),
      send: (fotos) => pedirSugerencias(fotos, ctl.signal),
      apply,
      isCancelled: () => ctl.signal.aborted,
      onProgress: (done, total) => setProgress({ running: true, done, total, message: null }),
    });
    abort.current = null;
    const notes = [
      outcome.cancelled ? `Frenaste al agente después de ${outcome.done} de ${targets.length} fotos. Lo que ya miró queda sugerido.` : null,
      outcome.error ? `${outcome.error} Podés seguir asignando los platos a mano.` : null,
      outcome.unreadable > 0 ? `${outcome.unreadable} ${outcome.unreadable === 1 ? "foto no se pudo leer" : "fotos no se pudieron leer"} y quedó sin revisar.` : null,
    ].filter(Boolean);
    setProgress({ running: false, done: outcome.done, total: targets.length, message: notes.length > 0 ? notes.join(" ") : `El agente revisó ${outcome.done} ${outcome.done === 1 ? "foto" : "fotos"}. Revisá cada sugerencia antes de subir.` });
  }, [rows, apply]);

  const cancel = useCallback(() => abort.current?.abort(), []);
  const dismiss = useCallback(() => setProgress(IDLE), []);

  return { pending: pending.length, progress, run, cancel, dismiss };
}
