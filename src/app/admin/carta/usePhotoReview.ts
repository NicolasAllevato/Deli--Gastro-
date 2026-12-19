"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MatchKind, MatchProduct, ReviewEntry } from "@/lib/catalog/photo-match";
import { matchWithFolder } from "@/lib/catalog/photo-folder";
import { applySuggestion, type AiNote } from "@/lib/agente-fotos/review";
import type { SugerenciaFoto } from "@/lib/agente-fotos/parse";

export interface ReviewRow extends ReviewEntry {
  key: string;
  file: File;
  previewUrl: string;
  /** Lo que dijo el agente de fotos, si ya la miró. */
  ai?: AiNote;
}

/** Filas de la revisión previa a subir. Dueño de las miniaturas (blob:): las libera al quitar, vaciar o desmontar. */
export function usePhotoReview() {
  const [rows, setRows] = useState<readonly ReviewRow[]>([]);
  const urls = useRef(new Set<string>());

  const release = (url: string) => {
    URL.revokeObjectURL(url);
    urls.current.delete(url);
  };

  useEffect(() => {
    const live = urls.current;
    return () => {
      live.forEach((u) => URL.revokeObjectURL(u));
      live.clear();
    };
  }, []);

  const add = useCallback((files: readonly File[], products: readonly MatchProduct[]) => {
    const fresh = files.map((file): ReviewRow => {
      const found = matchWithFolder(file.name, file.webkitRelativePath, products);
      const previewUrl = URL.createObjectURL(file);
      urls.current.add(previewUrl);
      return { key: crypto.randomUUID(), file, previewUrl, productId: found.productId, match: found.kind as MatchKind, manual: false };
    });
    setRows((prev) => [...prev, ...fresh]);
  }, []);

  const remove = useCallback((keys: readonly string[]) => {
    setRows((prev) => {
      prev.filter((r) => keys.includes(r.key)).forEach((r) => release(r.previewUrl));
      return prev.filter((r) => !keys.includes(r.key));
    });
  }, []);

  const setProduct = useCallback((key: string, productId: string | null) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, productId, manual: true } : r)));
  }, []);

  const applyAi = useCallback((sugerencias: readonly SugerenciaFoto[]) => {
    const byKey = new Map(sugerencias.map((s) => [s.id, s]));
    setRows((prev) => prev.map((r) => (byKey.has(r.key) ? applySuggestion(r, byKey.get(r.key) as SugerenciaFoto) : r)));
  }, []);

  const clear = useCallback(() => {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current.clear();
    setRows([]);
  }, []);

  return { rows, add, remove, setProduct, applyAi, clear };
}
