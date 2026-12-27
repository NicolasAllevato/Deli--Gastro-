"use client";

import { useCallback, useEffect, useState } from "react";
import type { Unlinked } from "@/lib/gambeta/unlinked";

async function fetchUnlinked(): Promise<Unlinked> {
  const res = await fetch("/api/admin/sitio/sin-vincular", { cache: "no-store" });
  const json = (await res.json().catch(() => null)) as (Unlinked & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo revisar qué falta en el sitio web.");
  return json;
}

/** Lo que falta sumar al sitio. Con `enabled` en false no pide nada (la ruta es solo del dueño). */
export function useUnlinked(enabled: boolean) {
  const [data, setData] = useState<Unlinked | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      setData(await fetchUnlinked());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo revisar qué falta en el sitio web.");
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetchUnlinked()
      .then((next) => alive && setData(next))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo revisar qué falta en el sitio web."));
    return () => { alive = false; };
  }, [enabled]);

  return { data, error, reload };
}
