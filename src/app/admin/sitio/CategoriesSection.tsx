"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Download, Loader2, Plus, Save } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { CATEGORY_NAME_MAX, CATEGORY_SUBTITLE_MAX } from "@/lib/gambeta/categories-limits";

interface CatDraft { siteId: string; name: string; subtitle: string; visible: boolean }
interface ProdDraft { siteProductId: string; siteCategoryId: string; name: string }
interface ServerState {
  categories: Array<CatDraft & { sortOrder: number }>;
  products: Array<ProdDraft & { sortOrder: number }>;
  empty: boolean;
  hasKey: boolean;
  pending: string[];
  siteError?: string;
}
interface Draft { categories: CatDraft[]; products: ProdDraft[] }

const toDraft = (s: ServerState): Draft => ({
  categories: s.categories.map(({ siteId, name, subtitle, visible }) => ({ siteId, name, subtitle, visible })),
  products: s.products.map(({ siteProductId, siteCategoryId, name }) => ({ siteProductId, siteCategoryId, name })),
});

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

/** Mueve el elemento `index` una posición (copia nueva). */
function swap<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

const inputClass = "w-full px-3 py-2 rounded-xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/40";

function MoveButtons({ label, index, count, onMove }: { label: string; index: number; count: number; onMove: (delta: -1 | 1) => void }) {
  return (
    <span className="flex flex-col shrink-0">
      <Button variant="icon" size="sm" aria-label={`Subir ${label}`} disabled={index === 0} onClick={() => onMove(-1)}>
        <ChevronUp size={14} aria-hidden />
      </Button>
      <Button variant="icon" size="sm" aria-label={`Bajar ${label}`} disabled={index === count - 1} onClick={() => onMove(1)}>
        <ChevronDown size={14} aria-hidden />
      </Button>
    </span>
  );
}

export function CategoriesSection({ onChanged }: { onChanged: () => void }) {
  const [state, setState] = useState<ServerState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<"save" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((next: ServerState) => { setState(next); setDraft(toDraft(next)); }, []);
  const load = useCallback(async () => {
    try {
      apply(await call<ServerState>("/api/admin/sitio/categorias"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer la carta.");
    }
  }, [apply]);

  useEffect(() => {
    let alive = true;
    call<ServerState>("/api/admin/sitio/categorias")
      .then((next) => alive && apply(next))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo leer la carta."));
    return () => { alive = false; };
  }, [apply]);

  const dirty = state && draft ? JSON.stringify(draft) !== JSON.stringify(toDraft(state)) : false;
  const patchCat = (id: string, changes: Partial<CatDraft>) =>
    setDraft((d) => (d ? { ...d, categories: d.categories.map((c) => (c.siteId === id ? { ...c, ...changes } : c)) } : d));
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  function moveProduct(categoryId: string, productId: string, delta: -1 | 1) {
    setDraft((d) => {
      if (!d) return d;
      const mine = d.products.filter((p) => p.siteCategoryId === categoryId);
      const moved = swap(mine, mine.findIndex((p) => p.siteProductId === productId), delta);
      let i = 0;
      return { ...d, products: d.products.map((p) => (p.siteCategoryId === categoryId ? moved[i++] : p)) };
    });
  }

  function addCategory() {
    const siteId = `new:${crypto.randomUUID()}`;
    setDraft((d) => (d ? { ...d, categories: [...d.categories, { siteId, name: "", subtitle: "", visible: true }] } : d));
  }

  async function importFromSite() {
    if (dirty && !window.confirm("Hay cambios sin guardar. Al traer lo nuevo del sitio se recarga la pantalla y se pierden. ¿Seguir?")) return;
    setBusy("import");
    setError(null);
    setNotice(null);
    try {
      const r = await call<{ categories: number; products: number }>("/api/admin/sitio/categorias", { method: "POST", body: "{}" });
      setNotice(r.categories + r.products > 0 ? `Se agregaron del sitio ${r.categories} categorías y ${r.products} productos en el orden.` : "No había categorías ni productos nuevos para traer.");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo traer del sitio.");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!draft) return;
    if (draft.categories.some((c) => !c.name.trim())) { setError("Cada categoría necesita un nombre."); return; }
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      await call("/api/admin/sitio/categorias", {
        method: "PUT",
        body: JSON.stringify({ categories: draft.categories, productIds: draft.products.map((p) => p.siteProductId) }),
      });
      setNotice("Guardado. Se publica en el sitio en unos segundos.");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="neumorphic rounded-2xl p-4 flex flex-col gap-4" aria-label="Carta del sitio: categorías y orden">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-48">
          <p className="font-bold text-gray-800 text-sm">Carta del sitio: categorías y orden</p>
          <p className="text-xs text-gray-500">
            Nombre, subtítulo, visibilidad y orden de las categorías, y el orden de los productos dentro de cada una. «Traer lo nuevo del sitio» solo agrega lo que falta, al final: no reemplaza lo que ya está en la app. Las categorías no se
            borran: se ocultan. Los precios, variantes y fotos no se tocan desde acá.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void importFromSite()} loading={busy === "import"} disabled={busy !== null || !state?.hasKey}
          leftIcon={<Download size={14} aria-hidden />}>
          Traer lo nuevo del sitio
        </Button>
      </div>

      {error && <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg">{error}</div>}
      {notice && <div role="status" className="badge-green text-xs font-bold px-3 py-2 rounded-lg">{notice}</div>}
      {!draft && !error && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Cargando…</p>}
      {state?.empty && (
        <p className="text-xs text-gray-600">Todavía no hay categorías cargadas: no se publica nada. Usá «Traer lo nuevo del sitio» para empezar con la carta actual.</p>
      )}
      {state?.siteError && <p className="text-xs text-gray-600">No se pudo comparar con el sitio: {state.siteError}</p>}
      {state && state.pending.length > 0 && <p className="text-xs font-bold text-gray-700">Pendiente de publicar: {state.pending.join(", ")}.</p>}

      {draft && draft.categories.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Categorías de la carta">
          {draft.categories.map((cat, i) => {
            const products = draft.products.filter((p) => p.siteCategoryId === cat.siteId);
            const isOpen = open.has(cat.siteId);
            const label = `la categoría ${cat.name || i + 1}`;
            return (
              <li key={cat.siteId} className="rounded-xl neumorphic-inset p-3 flex flex-col gap-3">
                <div className="flex items-start gap-2">
                  <MoveButtons label={label} index={i} count={draft.categories.length}
                    onMove={(delta) => setDraft((d) => (d ? { ...d, categories: swap(d.categories, i, delta) } : d))} />
                  <div className="flex-1 grid gap-2 sm:grid-cols-2">
                    <input value={cat.name} maxLength={CATEGORY_NAME_MAX} onChange={(e) => patchCat(cat.siteId, { name: e.target.value })}
                      aria-label={`Nombre de ${label}`} placeholder="Nombre" className={inputClass} />
                    <input value={cat.subtitle} maxLength={CATEGORY_SUBTITLE_MAX} onChange={(e) => patchCat(cat.siteId, { subtitle: e.target.value })}
                      aria-label={`Subtítulo de ${label}`} placeholder="Subtítulo (opcional)" className={inputClass} />
                  </div>
                  <Switch checked={cat.visible} onChange={(visible) => patchCat(cat.siteId, { visible })}
                    aria-label={cat.visible ? `Ocultar ${label}` : `Mostrar ${label}`} />
                </div>
                {products.length > 0 && (
                  <div>
                    <Button variant="secondary" size="sm" aria-expanded={isOpen} onClick={() => toggle(cat.siteId)}
                      leftIcon={isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}>
                      {isOpen ? "Ocultar productos" : `Ordenar productos (${products.length})`}
                    </Button>
                    {isOpen && (
                      <ol className="mt-2 flex flex-col gap-1" aria-label={`Productos de ${cat.name}`}>
                        {products.map((p, j) => (
                          <li key={p.siteProductId} className="flex items-center gap-2 text-sm text-gray-700">
                            <MoveButtons label={p.name} index={j} count={products.length} onMove={(delta) => moveProduct(cat.siteId, p.siteProductId, delta)} />
                            <span className="flex-1">{p.name}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {draft && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" size="sm" onClick={addCategory} disabled={busy !== null} leftIcon={<Plus size={14} aria-hidden />}>
            Agregar categoría
          </Button>
          <Button size="sm" onClick={() => void save()} loading={busy === "save"} disabled={!dirty || busy !== null} leftIcon={<Save size={14} aria-hidden />}>
            Guardar y publicar
          </Button>
        </div>
      )}
    </section>
  );
}
