"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProductChannels, SiteChannel } from "@/lib/gambeta/product-channels";

export interface SiteSection { id: string; name: string; channel: string }
interface Loaded { available: boolean; states?: Record<string, ProductChannels>; sections?: SiteSection[] }
export interface SetChannelResult { states: Record<string, ProductChannels>; errors: Array<{ id: string; name: string; message: string }>; skipped: number }

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json" } });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const load = () => call<Loaded>("/api/admin/sitio/canales");

/** Salón y Delivery de cada producto, leídos del sitio. Con `enabled` en false no pide nada (la ruta es solo del dueño). */
export function useSiteChannels(enabled: boolean) {
  const [states, setStates] = useState<Record<string, ProductChannels> | null>(null);
  const [sections, setSections] = useState<SiteSection[]>([]);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((next: Loaded) => {
    setStates(next.available ? (next.states ?? {}) : null);
    setSections(next.sections ?? []);
    setError(null);
  }, []);
  const fail = useCallback((e: unknown) => setError(e instanceof Error ? e.message : "No se pudo leer el sitio web."), []);

  const reload = useCallback(() => load().then(apply, fail), [apply, fail]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    load().then((next) => { if (alive) apply(next); }, (e: unknown) => { if (alive) fail(e); });
    return () => { alive = false; };
  }, [enabled, apply, fail]);

  const save = useCallback(async (ids: readonly string[], channel: SiteChannel, on: boolean): Promise<SetChannelResult> => {
    const result = await call<SetChannelResult>("/api/admin/sitio/canales", { method: "PUT", body: JSON.stringify({ ids, channel, on }) });
    setStates((prev) => ({ ...prev, ...result.states }));
    return result;
  }, []);

  const create = useCallback(async (appProductId: string, siteCategoryId: string, channels: readonly SiteChannel[]): Promise<void> => {
    await call("/api/admin/sitio/create-product", { method: "POST", body: JSON.stringify({ appProductId, siteCategoryId, channels }) });
    setStates((prev) => ({ ...prev, [appProductId]: { kind: "product", salon: channels.includes("salon"), delivery: channels.includes("delivery") } }));
  }, []);

  return { states, sections, error, reload, save, create };
}
