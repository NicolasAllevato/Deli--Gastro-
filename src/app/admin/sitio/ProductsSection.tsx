"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, Link2, Link2Off, Loader2, Plus, Save, Search, Trash2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { readProductoParam, resolveProductoTarget, productoAnchorId } from "@/lib/gambeta/producto-enlace";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { formatPesos, isNewId, removedItems, type EditProduct } from "@/lib/gambeta/products-model";
import { PRODUCT_DESCRIPTION_MAX, PRODUCT_NAME_MAX, VARIANT_LABEL_MAX } from "@/lib/gambeta/products-input";

interface LinkedInfo { variantId: string | null; appName: string | null; price: number | null }
interface StoredProduct extends EditProduct { dirty: boolean; lastError: string | null; linked: LinkedInfo[] }
interface PendingItem { siteId: string; name: string; lines: string[]; removals: string[] }
interface ServerState {
  products: StoredProduct[];
  categories: Array<{ siteId: string; name: string }>;
  empty: boolean;
  hasKey: boolean;
  pending: PendingItem[];
  siteError?: string;
}
type Draft = Pick<EditProduct, "name" | "description" | "variants">;
type Confirm = { siteId: string; title: string; items: string[]; run: () => Promise<void> };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const inputClass = "w-full px-3 py-2 rounded-xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/40";
const toDraft = (p: EditProduct): Draft => ({ name: p.name, description: p.description, variants: p.variants.map((v) => ({ ...v })) });

/** Precio de cada variante: solo lectura, con su origen (producto de Fudo vinculado o «sin vincular»). */
function VariantPrices({ product, variantId }: { product: StoredProduct; variantId: string | null }) {
  const link = product.linked.find((l) => l.variantId === variantId);
  const site = product.prices.filter((p) => p.variantId === variantId && p.amount !== null);
  if (link) {
    return (
      <p className="flex items-center gap-1 text-xs text-gray-600">
        <Link2 size={12} aria-hidden /> De Fudo: {link.appName ?? "producto de la app"}{link.price ? ` · ${formatPesos(link.price)}` : ""}
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-1 text-xs text-gray-500">
      <Link2Off size={12} aria-hidden /> Sin vincular a Fudo{site.length > 0 ? ` (en el sitio: ${site.map((p) => formatPesos(p.amount ?? 0)).join(" / ")})` : ": Consultar"}.
      Se vincula en «Vincular productos» más abajo.
    </p>
  );
}

function ProductEditor({ product, draft, onChange }: { product: StoredProduct; draft: Draft; onChange: (d: Draft) => void }) {
  const owned = new Set(product.linked.map((l) => l.variantId));
  const setVariant = (id: string, label: string) => onChange({ ...draft, variants: draft.variants.map((v) => (v.id === id ? { ...v, label } : v)) });
  return (
    <div className="flex flex-col gap-3 pt-3">
      <label className="flex flex-col gap-1 text-xs font-bold text-gray-600">
        Nombre
        <input value={draft.name} maxLength={PRODUCT_NAME_MAX} onChange={(e) => onChange({ ...draft, name: e.target.value })} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-bold text-gray-600">
        Descripción
        <textarea value={draft.description} maxLength={PRODUCT_DESCRIPTION_MAX} rows={3} onChange={(e) => onChange({ ...draft, description: e.target.value })} className={inputClass} />
      </label>
      <p className="text-xs text-gray-500">Los precios y si el producto se muestra salen de Fudo: no se editan acá.</p>
      <ul className="flex flex-col gap-2" aria-label={`Variantes de ${product.name}`}>
        {draft.variants.map((v) => (
          <li key={v.id} className="rounded-xl neumorphic-inset p-3 flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <input value={v.label} maxLength={VARIANT_LABEL_MAX} onChange={(e) => setVariant(v.id, e.target.value)} aria-label={`Nombre de la variante ${v.label || "nueva"} de ${product.name}`} className={inputClass} />
              <Button variant="icon" size="sm" aria-label={`Quitar la variante ${v.label || "nueva"} de ${product.name}`} disabled={owned.has(v.id)}
                onClick={() => onChange({ ...draft, variants: draft.variants.filter((x) => x.id !== v.id) })}>
                <Trash2 size={14} aria-hidden />
              </Button>
            </div>
            {isNewId(v.id) ? <p className="text-xs text-gray-500">Variante nueva: queda en «Consultar» hasta vincularla a un producto de Fudo.</p> : <VariantPrices product={product} variantId={v.id} />}
            {owned.has(v.id) && <p className="text-xs text-gray-500">Vinculada a Fudo: no se puede quitar desde acá.</p>}
          </li>
        ))}
        {draft.variants.length === 0 && (
          <li className="text-xs text-gray-500"><VariantPrices product={product} variantId={null} /></li>
        )}
      </ul>
      <div>
        <Button variant="secondary" size="sm" leftIcon={<Plus size={14} aria-hidden />}
          onClick={() => onChange({ ...draft, variants: [...draft.variants, { id: `new:${crypto.randomUUID()}`, label: "" }] })}>
          Agregar variante
        </Button>
      </div>
    </div>
  );
}

export function ProductsSection({ onChanged }: { onChanged: () => void }) {
  const [state, setState] = useState<ServerState | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await call<ServerState>("/api/admin/sitio/productos"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer la carta.");
    }
  }, []);
  useEffect(() => {
    let alive = true;
    call<ServerState>("/api/admin/sitio/productos")
      .then((s) => alive && setState(s))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo leer la carta."));
    return () => { alive = false; };
  }, []);

  // `?producto=<id>`: abre el editor de ese producto, lo resalta y lo lleva a la vista (una sola vez).
  const requested = readProductoParam(useSearchParams());
  const handled = useRef<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const target = state ? resolveProductoTarget(state.products, requested) : null;
  const targetId = target?.siteId ?? null;
  useEffect(() => {
    if (!target || handled.current === target.siteId) return;
    handled.current = target.siteId;
    setHighlight(target.siteId);
    setOpen(target.siteId);
    setDraft(toDraft(target));
    setQuery("");
    const timer = window.setTimeout(() => {
      document.getElementById(productoAnchorId(target.siteId))?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando cambia el producto pedido
  }, [targetId]);

  const groups = useMemo(() => {
    if (!state) return [];
    const q = query.trim().toLowerCase();
    const order = state.categories.map((c) => c.siteId);
    const names = new Map(state.categories.map((c) => [c.siteId, c.name]));
    const ids = [...new Set([...order, ...state.products.map((p) => p.categoryId)])];
    return ids
      .map((id) => ({ id, name: names.get(id) ?? "Categoría", items: state.products.filter((p) => p.categoryId === id && (!q || p.name.toLowerCase().includes(q))) }))
      .filter((g) => g.items.length > 0);
  }, [state, query]);

  async function run(key: string, task: () => Promise<string | void>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const message = await task();
      if (message) setNotice(message);
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
    } finally {
      setBusy(null);
    }
  }

  const importFromSite = () =>
    run("import", async () => {
      const r = await call<{ imported: number; skipped: number }>("/api/admin/sitio/productos", { method: "POST", body: "{}" });
      return r.imported > 0 ? `Se trajeron ${r.imported} productos nuevos del sitio.` : "No había productos nuevos para traer.";
    });

  const save = (p: StoredProduct, d: Draft, confirmDeletes: boolean) =>
    run(`save:${p.siteId}`, async () => {
      await call("/api/admin/sitio/productos", { method: "PUT", body: JSON.stringify({ siteId: p.siteId, ...d, confirmDeletes }) });
      setOpen(null);
      setDraft(null);
      return "Guardado. Se publica en el sitio en unos segundos.";
    });

  function trySave(p: StoredProduct) {
    if (!draft) return;
    if (draft.variants.some((v) => !v.label.trim())) { setError("Cada variante necesita un nombre."); return; }
    const owned = new Set(p.linked.map((l) => l.variantId));
    const gone = removedItems(p, { ...p, ...draft }, owned);
    if (gone.length === 0) { void save(p, draft, false); return; }
    setConfirm({ siteId: p.siteId, title: `Eliminar de «${p.name}»`, items: gone, run: () => save(p, draft, true) });
  }

  const confirmPending = (item: PendingItem) =>
    setConfirm({
      siteId: item.siteId,
      title: `Confirmar la baja en «${item.name}»`,
      items: item.removals,
      run: () => run(`pub:${item.siteId}`, async () => {
        await call("/api/admin/sitio/productos/publicar", { method: "POST", body: JSON.stringify({ siteIds: [item.siteId] }) });
        return "Bajas publicadas.";
      }),
    });

  return (
    <section className="neumorphic rounded-2xl p-4 flex flex-col gap-4" aria-label="Carta del sitio: productos">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-48">
          <p className="font-bold text-gray-800 text-sm">Carta del sitio: productos</p>
          <p className="text-xs text-gray-500">
            Nombre, descripción y variantes (alta, renombrar y baja con confirmación). Los precios y si se muestra salen siempre de Fudo.
            «Traer productos nuevos del sitio» solo agrega los que faltan: no cambia los que ya están en la app.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void importFromSite()} loading={busy === "import"} disabled={busy !== null || !state?.hasKey}
          leftIcon={<Download size={14} aria-hidden />}>
          Traer productos nuevos del sitio
        </Button>
      </div>

      {error && <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg">{error}</div>}
      {notice && <div role="status" className="badge-green text-xs font-bold px-3 py-2 rounded-lg">{notice}</div>}
      {!state && !error && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Cargando…</p>}
      {state?.empty && <p className="text-xs text-gray-600">Todavía no hay productos cargados: no se publica nada. Usá «Traer productos nuevos del sitio» para empezar.</p>}
      {state?.siteError && <p className="text-xs text-gray-600">No se pudo comparar con el sitio: {state.siteError}</p>}

      {state && state.pending.length > 0 && (
        <div className="flex flex-col gap-2" aria-label="Cambios de productos pendientes">
          {state.pending.map((item) => (
            <div key={item.siteId} className="rounded-xl neumorphic-inset p-3 text-xs text-gray-700 flex flex-col gap-1">
              <p className="font-bold">{item.name}</p>
              {item.lines.length > 0 && <ul className="list-disc pl-5">{item.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
              {item.removals.length > 0 && (
                <>
                  <p role="alert" className="badge-yellow font-bold px-2 py-1 rounded-lg">Baja sin confirmar (el sitio sigue mostrándolo): {item.removals.join("; ")}</p>
                  <div><Button size="sm" variant="secondary" onClick={() => confirmPending(item)} disabled={busy !== null}>Revisar y confirmar</Button></div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {state && state.products.length > 0 && (
        <>
          <label className="flex items-center gap-2 rounded-xl neumorphic-inset px-3 py-2">
            <Search size={14} aria-hidden className="text-gray-500" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar producto" aria-label="Buscar producto de la carta" className="flex-1 bg-transparent text-sm outline-none text-gray-800" />
          </label>
          {groups.map((g) => (
            <div key={g.id}>
              <h3 className="text-xs font-black uppercase text-gray-500 mb-1">{g.name}</h3>
              <ul className="flex flex-col gap-2">
                {g.items.map((p) => {
                  const isOpen = open === p.siteId;
                  const dirty = isOpen && draft ? JSON.stringify(draft) !== JSON.stringify(toDraft(p)) : false;
                  return (
                    <li key={p.siteId} id={productoAnchorId(p.siteId)}
                      className={`rounded-xl neumorphic-inset p-3 scroll-mt-24 ${highlight === p.siteId ? "ring-2 ring-brand-orange" : ""}`}>
                      <button type="button" className="w-full flex items-center gap-2 text-left" aria-expanded={isOpen}
                        onClick={() => { setOpen(isOpen ? null : p.siteId); setDraft(isOpen ? null : toDraft(p)); }}>
                        {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                        <span className="flex-1 font-bold text-sm text-gray-800">{p.name}</span>
                        <span className="text-xs text-gray-500">{p.variants.map((v) => v.label).join(" · ") || "sin variantes"}</span>
                        {p.dirty && <span className="badge-yellow text-xs font-bold px-2 py-0.5 rounded-lg">Sin publicar</span>}
                      </button>
                      {p.lastError && <p className="text-xs text-gray-700 font-bold mt-1">Último error al publicar: {p.lastError}</p>}
                      {isOpen && draft && (
                        <>
                          <ProductEditor product={p} draft={draft} onChange={setDraft} />
                          <div className="flex justify-end pt-3">
                            <Button size="sm" onClick={() => trySave(p)} loading={busy === `save:${p.siteId}`} disabled={!dirty || busy !== null} leftIcon={<Save size={14} aria-hidden />}>
                              Guardar y publicar
                            </Button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </>
      )}

      <Modal open={confirm !== null} onClose={() => setConfirm(null)} title={confirm?.title ?? ""} size="md"
        description="Esto se elimina del sitio y no se puede deshacer desde acá."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>Cancelar</Button>
            <Button size="sm" onClick={() => { const c = confirm; setConfirm(null); void c?.run(); }}>Confirmar y publicar</Button>
          </>
        }>
        <ul className="list-disc pl-5 text-sm text-gray-700">{confirm?.items.map((i) => <li key={i}>{i}</li>)}</ul>
      </Modal>
    </section>
  );
}
