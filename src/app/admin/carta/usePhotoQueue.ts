"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { compressImage } from "@/lib/gambeta/imagen-comprimir";
import { runPhotoQueue, type JobState, type PhotoJob } from "@/lib/catalog/photo-queue";

/** Estado de cada foto de la cola; al quedar una asignada avisa para refrescar la grilla sin recargar. */
export function usePhotoQueue(onAssigned: (productId: string, url: string) => void) {
  const [states, setStates] = useState<Readonly<Record<string, JobState>>>({});
  // Una señal por tanda: con una sola compartida, empezar otra tanda reactivaría la que se canceló.
  const activeRuns = useRef(new Set<AbortController>());
  const assigned = useRef(onAssigned);
  useEffect(() => {
    assigned.current = onAssigned;
  });
  const stopAll = useCallback(() => activeRuns.current.forEach((r) => r.abort()), []);
  useEffect(() => stopAll, [stopAll]);

  const run = useCallback(async (jobs: readonly PhotoJob[]) => {
    const thisRun = new AbortController();
    activeRuns.current.add(thisRun);
    const productOf = new Map(jobs.map((j) => [j.key, j.productId]));
    const results = await runPhotoQueue(jobs, {
      compress: compressImage,
      fetchFn: (input, init) => fetch(input, init),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      isCancelled: () => thisRun.signal.aborted,
      onState: (key, state) => {
        if (!thisRun.signal.aborted) setStates((prev) => ({ ...prev, [key]: state }));
        const productId = productOf.get(key);
        if (state.phase === "lista" && productId) assigned.current(productId, state.url);
      },
    });
    activeRuns.current.delete(thisRun);
    return results;
  }, []);

  /** Deja de arrancar fotos nuevas (la que va subiendo termina) y olvida los estados de esas claves. */
  const forget = useCallback((keys: readonly string[], stop = false) => {
    if (stop) stopAll();
    setStates((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !keys.includes(k))));
  }, [stopAll]);

  return { states, run, forget };
}
