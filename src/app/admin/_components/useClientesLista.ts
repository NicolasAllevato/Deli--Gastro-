"use client";

import { useCallback, useEffect, useState } from "react";
import type { AdminClient, AdminClientPage, ClientFilter, ClientSort } from "@/lib/clients/admin-list";

const DEBOUNCE_MS = 300;

interface Settled { key: string; error: string | null }

/** Busca, filtra y pagina la lista de clientes del panel. Las respuestas viejas (por seguir tipeando) se descartan. */
export function useClientesLista() {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilterState] = useState<ClientFilter>("todos");
  const [sort, setSortState] = useState<ClientSort>("nombre");
  const [page, setPage] = useState(1);
  const [reloads, setReloads] = useState(0);
  const [shown, setShown] = useState<AdminClientPage | null>(null);
  const [settled, setSettled] = useState<Settled | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(input.trim());
      setPage(1);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const key = JSON.stringify([q, filter, sort, page, reloads]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ filter, sort, page: String(page) });
    if (q) params.set("q", q);
    fetch(`/api/admin/clients?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as Partial<AdminClientPage> & { error?: string };
        if (!res.ok) throw new Error(json.error ?? "No se pudo leer la lista de clientes.");
        setShown(json as AdminClientPage);
        setSettled({ key, error: null });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setSettled({ key, error: e instanceof Error ? e.message : "No se pudo leer la lista de clientes." });
      });
    return () => controller.abort();
  }, [key, q, filter, sort, page]);

  const setFilter = useCallback((value: ClientFilter) => { setFilterState(value); setPage(1); }, []);
  const setSort = useCallback((value: ClientSort) => { setSortState(value); setPage(1); }, []);
  const reload = useCallback(() => setReloads((n) => n + 1), []);
  const patchClient = useCallback((id: string, patch: Partial<AdminClient>) => {
    setShown((current) => (current ? { ...current, clients: current.clients.map((c) => (c.id === id ? { ...c, ...patch } : c)) } : current));
  }, []);

  const loading = settled?.key !== key;
  return {
    input, setInput, filter, setFilter, sort, setSort, page, setPage, reload, patchClient,
    data: shown, loading, error: loading ? null : settled?.error ?? null, searching: q !== "",
  };
}
