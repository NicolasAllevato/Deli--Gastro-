"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, ChevronUp, Download, Eye, FileText, PencilLine, Plus, RefreshCw, Save, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/lib/buttonClasses";
import { formatMoney } from "@/lib/orders";
import type { PickerProduct } from "./ProductPicker";
import { CartaPreview } from "./CartaPreview";
import { CartaSeccionCard, type ItemDraft, type SeccionDraft } from "./CartaSeccionCard";
import { alertClass, blockClass } from "./carta-ui";

interface AdminVista {
  secciones: SeccionDraft[];
  sinVincular: { id: string; nombre: string; precio: number; categoria: string | null }[];
}

type Panel = "editar" | "vista";

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  if (to < 0 || to >= list.length) return [...list];
  const copy = [...list];
  const [it] = copy.splice(from, 1);
  copy.splice(to, 0, it);
  return copy;
};
const toDraft = (v: AdminVista): SeccionDraft[] =>
  v.secciones.map((s) => ({
    id: s.id, titulo: s.titulo, columnas: s.columnas, estilo: s.estilo, nota: s.nota, activo: s.activo,
    items: s.items.map((i): ItemDraft => ({ id: i.id, nombre: i.nombre, nota: i.nota, producto_id: i.producto_id, producto_id_2: i.producto_id_2, activo: i.activo })),
  }));

async function fetchCarta(): Promise<AdminVista> {
  const res = await fetch("/api/admin/carta", { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as AdminVista & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo cargar la carta.");
  return json;
}

/** Editor de la carta estructurada: secciones, líneas, productos vinculados, vista previa del PDF y descarga. */
export function CartaEstructurada({ products, pdfVersion }: { products: readonly PickerProduct[]; pdfVersion: number }) {
  const [secciones, setSecciones] = useState<SeccionDraft[]>([]);
  const [sinVincular, setSinVincular] = useState<AdminVista["sinVincular"]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(pdfVersion);
  const [panel, setPanel] = useState<Panel>("editar");
  const [abiertas, setAbiertas] = useState<ReadonlySet<string>>(new Set());
  const [bloqueAbierto, setBloqueAbierto] = useState(true);

  const apply = (v: AdminVista) => {
    setSecciones(toDraft(v));
    setSinVincular(v.sinVincular);
    setDirty(false);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      apply(await fetchCarta());
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo cargar la carta.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    fetchCarta()
      .then((v) => alive && apply(v))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "No se pudo cargar la carta."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const edit = (next: SeccionDraft[]) => {
    setSecciones(next);
    setDirty(true);
    setNotice(null);
  };
  const editSeccion = (si: number, patch: Partial<SeccionDraft>) => edit(secciones.map((s, i) => (i === si ? { ...s, ...patch } : s)));
  const addItem = (si: number) =>
    editSeccion(si, { items: [...secciones[si].items, { id: newId("item"), nombre: "Nueva línea", nota: null, producto_id: null, producto_id_2: null, activo: true }] });

  const abrir = (ids: readonly string[]) => setAbiertas((prev) => new Set([...prev, ...ids]));
  const alternar = (id: string) =>
    setAbiertas((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const todasAbiertas = secciones.length > 0 && secciones.every((s) => abiertas.has(s.id));
  const addSeccion = () => {
    const id = newId("sec");
    edit([...secciones, { id, titulo: "Nueva sección", columnas: [], estilo: "lista", nota: null, activo: true, items: [] }]);
    abrir([id]);
  };

  const save = async () => {
    const incompletas = secciones.filter((s) => s.titulo.trim() === "" || s.items.some((i) => i.nombre.trim() === ""));
    if (incompletas.length > 0) {
      abrir(incompletas.map((s) => s.id));
      setError("Completá el título de cada sección y el nombre de cada línea: los campos vacíos están marcados en rojo.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/carta", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secciones }),
      });
      const json = (await res.json().catch(() => ({}))) as AdminVista & { error?: string };
      if (!res.ok) throw new Error(json.error ?? "No se pudo guardar la carta.");
      apply(json);
      setVersion(Date.now());
      setNotice("Carta guardada. El PDF, el portal y el bot ya usan esta versión.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la carta.");
    } finally {
      setSaving(false);
    }
  };

  const pdfUrl = `/api/public/carta.pdf?v=${version}`;
  const showEditor = panel === "editar";

  return (
    <section className="space-y-4" aria-labelledby="carta-estructurada-titulo">
      <div className={`${blockClass} xl:sticky xl:top-0 z-20 p-4 space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="carta-estructurada-titulo" className="flex items-center gap-2 font-headline font-black text-base text-gray-800">
              <FileText size={18} aria-hidden /> Carta impresa (PDF)
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">Secciones y líneas como en la carta del local. Los precios salen siempre de los productos (Fudo).</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span role="status" className="text-[11px] font-bold text-[var(--app-warn)]">Cambios sin guardar</span>}
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading || saving} leftIcon={<RefreshCw size={14} aria-hidden />}>Recargar</Button>
            <a href={`${pdfUrl}&descargar=1`} className={buttonClasses("secondary", "sm")}><Download size={14} aria-hidden /> Descargar PDF</a>
            <Button size="sm" onClick={() => void save()} loading={saving} disabled={!dirty || loading} leftIcon={<Save size={14} aria-hidden />}>Guardar carta</Button>
            {bloqueAbierto && secciones.length > 0 && (
              <Button size="sm" variant="secondary" onClick={() => setAbiertas(todasAbiertas ? new Set() : new Set(secciones.map((s) => s.id)))} leftIcon={todasAbiertas ? <ChevronsDownUp size={14} aria-hidden /> : <ChevronsUpDown size={14} aria-hidden />}>
                {todasAbiertas ? "Contraer todo" : "Expandir todo"}
              </Button>
            )}
            <Button size="sm" variant="secondary" aria-expanded={bloqueAbierto} aria-controls="carta-estructurada-cuerpo" onClick={() => setBloqueAbierto((v) => !v)} leftIcon={bloqueAbierto ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}>
              {bloqueAbierto ? "Contraer carta" : "Expandir carta"}
            </Button>
          </div>
        </div>

        {bloqueAbierto && (
          <div role="tablist" aria-label="Panel de la carta" className="xl:hidden grid grid-cols-2 gap-1 rounded-xl border border-[var(--app-border)] p-1">
            {([["editar", "Editar", PencilLine], ["vista", "Vista previa", Eye]] as const).map(([id, text, Icon]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`carta-tab-${id}`}
                aria-selected={panel === id}
                aria-controls={`carta-panel-${id}`}
                onClick={() => setPanel(id)}
                className={`flex items-center justify-center gap-1.5 min-h-10 rounded-lg text-xs font-bold transition-colors ${panel === id ? "neumorphic-inset text-[var(--app-accent-text)]" : "text-gray-500 hover:text-gray-700"}`}
              >
                <Icon size={14} aria-hidden /> {text}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p role="alert" className={`${alertClass} text-red-600 bg-red-50 border-red-100`}>{error}</p>}
      {notice && <p role="status" className={`${alertClass} text-emerald-700 bg-emerald-50 border-emerald-100`}>{notice}</p>}

      <div id="carta-estructurada-cuerpo" hidden={!bloqueAbierto} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_440px] xl:items-start">
        <div id="carta-panel-editar" className={`space-y-4 min-w-0 ${showEditor ? "" : "hidden xl:block"}`}>
          {loading && <p className="text-xs text-gray-500">Cargando carta…</p>}
          {!loading && secciones.length === 0 && (
            <p className={`${blockClass} text-xs text-gray-500 p-4`}>Todavía no hay carta armada: el PDF sale por categorías. Agregá una sección para empezar.</p>
          )}
          {secciones.map((s, si) => (
            <CartaSeccionCard
              key={s.id}
              seccion={s}
              index={si}
              total={secciones.length}
              products={products}
              abierta={abiertas.has(s.id)}
              onToggle={() => alternar(s.id)}
              onChange={(patch) => editSeccion(si, patch)}
              onMove={(to) => edit(move(secciones, si, to))}
              onRemove={() => edit(secciones.filter((_, i) => i !== si))}
              onAddItem={() => addItem(si)}
            />
          ))}
          <Button size="sm" variant="secondary" leftIcon={<Plus size={14} aria-hidden />} onClick={addSeccion}>
            Agregar sección
          </Button>

          {sinVincular.length > 0 && (
            <div className={`${blockClass} p-4 space-y-2`} role="region" aria-label="Productos fuera de la carta">
              <h3 className="flex items-center gap-2 text-xs font-bold text-[var(--app-warn)]"><TriangleAlert size={14} aria-hidden /> {sinVincular.length} producto(s) visibles en el portal que no están en la carta</h3>
              <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2 text-xs text-gray-600">
                {sinVincular.map((p) => <li key={p.id} className="py-1 border-b border-[var(--app-border)]">{p.nombre} · {formatMoney(p.precio)}{p.categoria ? ` · ${p.categoria}` : ""}</li>)}
              </ul>
            </div>
          )}
        </div>

        <aside id="carta-panel-vista" className={`min-w-0 xl:sticky xl:top-36 ${showEditor ? "hidden xl:block" : ""}`}>
          <CartaPreview pdfUrl={pdfUrl} dirty={dirty} />
        </aside>
      </div>
    </section>
  );
}
