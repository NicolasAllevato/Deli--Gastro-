"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { matchPhoto, type MatchKind, type MatchProduct, type ReviewEntry } from "@/lib/catalog/photo-match";

export interface ReviewRow extends ReviewEntry {
  key: string;
  file: File;
  previewUrl: string;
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
      const found = matchPhoto(file.name, products);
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

  const clear = useCallback(() => {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current.clear();
    setRows([]);
  }, []);

  return { rows, add, remove, setProduct, clear };
}
