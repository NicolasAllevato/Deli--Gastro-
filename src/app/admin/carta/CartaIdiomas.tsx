"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Languages, RefreshCw, Save, Search, SearchX, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { filaCoincide } from "@/lib/carta/buscar";
import { MAX_TEXTOS_SUGERIR } from "@/lib/carta/sugerir";
import { ajustesParaGuardar, MAX_TEXTO, type TraduccionTexto } from "@/lib/carta/traducciones";
import type { FilaTraduccion, VistaTraducciones } from "@/lib/carta/vista-admin";
import { alertClass, blockClass, controlClass, labelClass } from "./carta-ui";

type Idioma = "en" | "pt";
const ETIQUETA: Record<Idioma, string> = { en: "English", pt: "Português" };

const sinTraducir = (f: FilaTraduccion): boolean => f.en.trim() === "" || f.pt.trim() === "";

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

/** Idiomas de la carta web: traducción efectiva de cada texto de la carta guardada (ajuste del local o base). */
export function CartaIdiomas() {
  const [filas, setFilas] = useState<FilaTraduccion[]>([]);
  const [otros, setOtros] = useState<VistaTraducciones["otros"]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [soloFaltan, setSoloFaltan] = useState<Set<string> | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [consulta, setConsulta] = useState("");
  const [encontrados, setEncontrados] = useState<Set<string> | null>(null);

  const aplicar = (v: VistaTraducciones) => {
    setFilas(v.filas);
    setOtros(v.otros);
    setDirty(false);
    setSoloFaltan(null);
    setEncontrados(null);
    setConsulta("");
  };

  const cargar = async () => {
    setLoading(true);
    setError(null);
    try {
      aplicar(await pedir<VistaTraducciones>("/api/admin/carta/traducciones"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las traducciones.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let alive = true;
    pedir<VistaTraducciones>("/api/admin/carta/traducciones")
      .then((v) => alive && aplicar(v))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "No se pudieron cargar las traducciones."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const faltan = useMemo(() => filas.filter(sinTraducir).length, [filas]);
  const filtrando = soloFaltan !== null || encontrados !== null;
  const visibles = filas.filter((f) => (!soloFaltan || soloFaltan.has(f.texto)) && (!encontrados || encontrados.has(f.texto)));

  const editar = (texto: string, idioma: Idioma, valor: string) => {
    setFilas((prev) => prev.map((f) => (f.texto === texto ? { ...f, [idioma]: valor } : f)));
    setDirty(true);
    setNotice(null);
  };

  // La lista filtrada se fija al cambiar el buscador: editar un texto no lo saca de la lista mientras se escribe.
  const buscar = (valor: string) => {
    setConsulta(valor);
    setEncontrados(valor.trim() ? new Set(filas.filter((f) => filaCoincide(f, valor)).map((f) => f.texto)) : null);
  };

  const alternarFiltro = (activo: boolean) => setSoloFaltan(activo ? new Set(filas.filter(sinTraducir).map((f) => f.texto)) : null);

  const completarConIa = async () => {
    const pendientes = filas.filter(sinTraducir).slice(0, MAX_TEXTOS_SUGERIR);
    if (pendientes.length === 0) return;
    setSuggesting(true);
    setError(null);
    try {
      const r = await pedir<{ sugerencias: { texto: string; en: string; pt: string }[] }>("/api/admin/carta/traducciones/sugerir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ textos: pendientes.map((f) => f.texto) }),
      });
      const porTexto = new Map(r.sugerencias.map((s) => [s.texto, s]));
      setFilas((prev) =>
        prev.map((f) => {
          const s = porTexto.get(f.texto);
          return s ? { ...f, en: f.en.trim() ? f.en : s.en, pt: f.pt.trim() ? f.pt : s.pt } : f;
        }),
      );
      setDirty(true);
      setNotice(`La IA completó ${r.sugerencias.length} texto(s) vacíos. Revisalos y tocá Guardar traducciones: todavía no se guardó nada.`);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar con IA.");
    } finally {
      setSuggesting(false);
    }
  };

  const guardar = async () => {
    setSaving(true);
    setError(null);
    try {
      const editado = new Map<string, TraduccionTexto>();
      for (const o of otros) editado.set(o.texto, { en: o.en, pt: o.pt });
      for (const f of filas) editado.set(f.texto, { en: f.en, pt: f.pt });
      await pedir<{ ok: boolean }>("/api/admin/carta/traducciones", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ traducciones: ajustesParaGuardar(editado) }),
      });
      setDirty(false);
      setNotice("Traducciones guardadas. La carta web ya las usa.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`${blockClass} p-5 space-y-4`} aria-labelledby="carta-idiomas-titulo">
      <div className="space-y-1">
        <h2 id="carta-idiomas-titulo" className="font-headline font-black text-base text-gray-800">
          <button
            type="button"
            aria-expanded={abierto}
            aria-controls="carta-idiomas-cuerpo"
            onClick={() => setAbierto((v) => !v)}
            className="flex min-h-10 w-full items-center gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent-text)]/40"
          >
            {abierto ? <ChevronDown size={16} aria-hidden className="shrink-0" /> : <ChevronRight size={16} aria-hidden className="shrink-0" />}
            <Languages size={18} aria-hidden className="shrink-0" /> Idiomas de la carta
          </button>
        </h2>
        <p className="text-xs text-gray-500">Textos de la carta en English y Português.</p>
        <p className="flex flex-wrap items-center gap-x-3 text-xs font-bold text-gray-500">
          <span>{faltan} sin traducir de {filas.length}</span>
          {dirty && <span role="status" className="text-[var(--app-warn)]">Cambios sin guardar</span>}
        </p>
      </div>

      {error && <p role="alert" className={`${alertClass} text-red-600 bg-red-50 border-red-100`}>{error}</p>}

      <div id="carta-idiomas-cuerpo" hidden={!abierto} className="space-y-4">
        {abierto && (
          <>
            <p className="text-xs text-gray-500">
              Lo que dejes vacío se muestra en español. Si cambiás la carta, guardala antes y recargá esta lista.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => void cargar()} disabled={loading || saving || suggesting} leftIcon={<RefreshCw size={14} aria-hidden />}>Recargar</Button>
              <Button size="sm" variant="secondary" onClick={() => void completarConIa()} loading={suggesting} disabled={loading || saving || faltan === 0} leftIcon={<Sparkles size={14} aria-hidden />}>Completar con IA</Button>
              <Button size="sm" onClick={() => void guardar()} loading={saving} disabled={!dirty || loading} leftIcon={<Save size={14} aria-hidden />}>Guardar traducciones</Button>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <label className="block min-w-48 flex-1">
                <span className={labelClass}>Buscar producto</span>
                <span className="relative mt-1 block">
                  <Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input type="search" className={`${controlClass} pl-9`} value={consulta} placeholder="Español, English o Português" onChange={(e) => buscar(e.target.value)} />
                </span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-sm font-bold text-gray-700">
                <input type="checkbox" className="h-4 w-4" checked={soloFaltan !== null} onChange={(e) => alternarFiltro(e.target.checked)} />
                Solo sin traducir
              </label>
            </div>
            {filtrando && <p role="status" className="text-xs font-bold text-gray-500">{visibles.length} de {filas.length} texto(s)</p>}

            {notice && <p role="status" className={`${alertClass} text-emerald-700 bg-emerald-50 border-emerald-100`}>{notice}</p>}
            {loading && <p role="status" className="text-xs text-gray-500">Cargando…</p>}
            {!loading && !error && filas.length === 0 && <p className="text-xs text-gray-500">La carta guardada todavía no tiene textos para traducir.</p>}
            {!loading && filas.length > 0 && visibles.length === 0 && (
              <p className="flex items-center gap-2 text-sm text-gray-500">
                <SearchX size={16} aria-hidden />
                {consulta.trim() ? `Sin resultados para «${consulta.trim()}»` : "Sin resultados"}
              </p>
            )}

            <ul className="space-y-3" aria-label="Textos de la carta">
              {visibles.map((f) => (
                <li key={f.texto} className="grid gap-2 border-t border-[var(--app-border)] pt-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-end">
                  <p className="text-sm font-bold text-gray-800 break-words">{f.texto}</p>
                  {(["en", "pt"] as const).map((id) => (
                    <label key={id} className="block min-w-0">
                      <span className={labelClass}>{ETIQUETA[id]}</span>
                      <input
                        className={controlClass}
                        value={f[id]}
                        maxLength={MAX_TEXTO}
                        placeholder="Sin traducir"
                        aria-label={`${ETIQUETA[id]}: ${f.texto}`}
                        onChange={(e) => editar(f.texto, id, e.target.value)}
                      />
                    </label>
                  ))}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
