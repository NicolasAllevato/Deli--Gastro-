"use client";

import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { readProductoParam } from "@/lib/gambeta/producto-enlace";
import NextImage from "next/image";
import { Plus, Edit2, Trash2, Settings2, Image as ImageIcon, Tag, Search } from "lucide-react";
import type { Category, Product } from "@/types/catalog";
import { ProductForm } from "./_components/ProductForm";
import { CategoryFormModal } from "./_components/CategoryFormModal";
import { ManageCategoriesModal } from "./_components/ManageCategoriesModal";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { canAccessPath } from "@/lib/auth/permissions";
import type { SiteChannel } from "@/lib/gambeta/product-channels";
import { AddToSiteModal } from "./_components/AddToSiteModal";
import { SITE_CHANNEL_LABEL, SiteChannelSwitches } from "./_components/SiteChannelSwitches";
import { useSiteChannels } from "./_components/useSiteChannels";
import { useAdminAccess, useCanEdit } from "../_components/AdminAccess";
import { VisibilityBulkBar, patchVisibility, type VisibilityKey } from "../_components/VisibilityBulkBar";
import { hasComboWord } from "@/lib/promo-names";
import { matchesSearch } from "@/lib/catalog/search";

/** Filtros del sitio: solo cuando se pudo leer en qué carta está cada producto. */
type SiteFilter = "salon" | "delivery" | "missing";
const SITE_FILTERS: { id: SiteFilter; label: string }[] = [
  { id: "delivery", label: "Delivery" },
  { id: "salon", label: "Salón" },
  { id: "missing", label: "Faltan en el sitio" },
];

type ProductFilter = "all" | "visible" | "hidden" | "no_photo" | "combos";
const FILTERS: { id: ProductFilter; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "visible", label: "En el portal" },
  { id: "hidden", label: "Fuera del portal" },
  { id: "no_photo", label: "Sin foto" },
  { id: "combos", label: "Combos y promos" },
];

/** Combo o promo: «combo»/«promo» en el nombre o en la categoría (misma regla que el sync de Fudo y los informes). */
const isComboLike = (p: Product, categoryName: string | undefined): boolean => hasComboWord(p.name) || hasComboWord(categoryName);

const matchesFilter = (p: Product, f: ProductFilter, categoryName?: string): boolean =>
  f === "all" ? true
  : f === "combos" ? isComboLike(p, categoryName)
  : f === "visible" ? p.show_in_portal !== false
  : f === "hidden" ? p.show_in_portal === false
  : !p.image_url;

interface Props {
  initialCategories: Category[];
  initialProducts: Product[];
}

/** Respuesta de la API → forma que usa la UI (category_id nunca es null). */
function toProduct(row: Product & { category_id: string | null; price: number | string }): Product {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price: Number(row.price),
    image_url: row.image_url,
    category_id: row.category_id ?? "",
    is_active: row.is_active,
    show_in_portal: row.show_in_portal !== false,
    show_in_site: row.show_in_site !== false,
    sin_tacc: row.sin_tacc === true,
    solo_retiro: row.solo_retiro === true,
    points_per_100: row.points_per_100 === null ? null : Number(row.points_per_100),
    fudo_id: row.fudo_id ?? null,
  };
}

async function api<T>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la acción.");
  return json;
}

export default function ProductosClient({ initialCategories, initialProducts }: Props) {
  // Con "ver" la lista y los filtros siguen disponibles; las acciones de edición no se muestran (el servidor igual las rechaza).
  const canEdit = useCanEdit("catalogo.productos");
  const [categories, setCategories] = useState<Category[]>(initialCategories);
  const [products, setProducts]     = useState<Product[]>(initialProducts);
  const [error, setError]           = useState<string | null>(null);
  const [filter, setFilter]         = useState<ProductFilter | SiteFilter>("all");
  const [query, setQuery]           = useState("");
  const [savingPortal, setSavingPortal] = useState<ReadonlySet<string>>(new Set());
  const [savingSite, setSavingSite] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const categoryNameOf = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const site = useSiteChannels(canAccessPath(useAdminAccess(), "/admin/sitio"));
  const [savingChannel, setSavingChannel] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<Product | null>(null);
  const { states } = site;
  const filters = states ? [...FILTERS.slice(0, 1), ...SITE_FILTERS, ...FILTERS.slice(1)] : FILTERS;
  const inFilter = useCallback((p: Product, f: ProductFilter | SiteFilter): boolean => {
    const category = categoryNameOf.get(p.category_id);
    const state = states?.[p.id];
    if (f === "salon" || f === "delivery") return state?.kind === "promotion" ? p.show_in_site !== false : state?.kind === "product" && state[f];
    if (f === "missing") return p.is_active && state?.kind === "missing" && !isComboLike(p, category);
    return matchesFilter(p, f, category);
  }, [states, categoryNameOf]);
  const shown = useMemo(() => products.filter((p) => inFilter(p, filter) && matchesSearch(p.name, query)), [products, filter, inFilter, query]);
  const counts = Object.fromEntries(filters.map((f) => [f.id, products.filter((p) => inFilter(p, f.id)).length]));

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // Acción masiva sobre los seleccionados (de a MAX por pedido; el servidor publica una sola vez).
  const applyBulk = (key: VisibilityKey, next: boolean) => {
    const ids = shown.filter((p) => selected.has(p.id)).map((p) => p.id);
    if (ids.length === 0) return;
    const where = key === "show_in_portal" ? "el portal" : "el sitio web";
    if (!confirm(`${next ? "Mostrar" : "Ocultar"} ${ids.length} producto(s) en ${where}?`)) return;
    setError(null);
    setNotice(null);
    setBulkBusy(true);
    void (async () => {
      try {
        const saved: Array<Product & { category_id: string | null; price: number | string }> = [];
        for (let i = 0; i < ids.length; i += 100) {
          saved.push(...(await patchVisibility<Product & { category_id: string | null; price: number | string }>(ids.slice(i, i + 100), key, next)));
        }
        const byId = new Map(saved.map((row) => [row.id, toProduct(row)]));
        setProducts((prev) => prev.map((p) => byId.get(p.id) ?? p));
        setNotice(`${byId.size} producto(s) ${next ? "visibles" : "ocultos"} en ${where}.`);
        setSelected(new Set());
      } catch (e: unknown) {
        setError(`No se pudo cambiar la visibilidad: ${e instanceof Error ? e.message : "Error desconocido."}`);
      } finally {
        setBulkBusy(false);
      }
    })();
  };

  // Con las dos cartas apagadas el servidor también apaga «Mostrar en el sitio web»: la lista lo refleja.
  const syncShowInSite = (saved: Awaited<ReturnType<typeof site.save>>["states"]) =>
    setProducts((prev) => prev.map((p) => {
      const state = saved[p.id];
      return state?.kind === "product" ? { ...p, show_in_site: state.salon || state.delivery } : p;
    }));

  const toggleChannel = (product: Product, channel: SiteChannel, on: boolean) => {
    setError(null);
    setNotice(null);
    setSavingChannel((prev) => new Set(prev).add(product.id));
    void site.save([product.id], channel, on)
      .then((result) => {
        if (result.errors.length > 0) throw new Error(result.errors[0]!.message);
        syncShowInSite(result.states);
        setNotice(on ? `Listo. «${product.name}» ya se ve en ${SITE_CHANNEL_LABEL[channel]}.` : `Sacaste «${product.name}» de ${SITE_CHANNEL_LABEL[channel]}.`);
      })
      .catch((e: unknown) => setError(`No se guardó: «${product.name}» sigue como antes. ${e instanceof Error ? e.message : ""}`))
      .finally(() => setSavingChannel((prev) => new Set([...prev].filter((id) => id !== product.id))));
  };

  const applyChannelBulk = (channel: SiteChannel, on: boolean) => {
    const picked = shown.filter((p) => selected.has(p.id));
    const ids = picked.filter((p) => states?.[p.id]?.kind === "product").map((p) => p.id);
    const where = SITE_CHANNEL_LABEL[channel];
    const left = picked.length - ids.length;
    setError(null);
    setNotice(null);
    if (ids.length === 0) {
      setError("Los elegidos son promos o todavía no están en el sitio: agregalos de a uno con «Agregar al sitio».");
      return;
    }
    if (!confirm(`¿${on ? "Poner" : "Sacar"} ${ids.length} producto(s) ${on ? "en" : "de"} ${where}?${left > 0 ? ` Hay ${left} que no cambian (promos o sin agregar al sitio).` : ""}`)) return;
    setBulkBusy(true);
    void (async () => {
      let done = 0;
      const failed: string[] = [];
      try {
        for (let i = 0; i < ids.length; i += 100) {
          const result = await site.save(ids.slice(i, i + 100), channel, on);
          syncShowInSite(result.states);
          done += Object.keys(result.states).length;
          failed.push(...result.errors.map((e) => e.name));
        }
        setSelected(new Set());
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "No se pudo completar la acción.");
      } finally {
        if (failed.length > 0) setError(`No se pudo cambiar: ${failed.join(", ")}.`);
        if (done > 0) setNotice(`${done} producto(s) ${on ? "en" : "fuera de"} ${where}.`);
        setBulkBusy(false);
      }
    })();
  };

  // Ejecuta una acción contra la API y muestra el error si falla.
  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la acción.");
    }
  };

  // `?producto=<id>` (enlace directo): el formulario nace abierto en ese producto, solo al montar.
  const requested = readProductoParam(useSearchParams());
  const [linkedProduct] = useState(() => initialProducts.find((p) => p.id === requested) ?? null);
  const [isProductFormOpen,  setIsProductFormOpen]  = useState(linkedProduct !== null);
  const [editingProduct,     setEditingProduct]      = useState<Product | null>(linkedProduct);
  const [isCategoryFormOpen, setIsCategoryFormOpen]  = useState(false);
  const [editingCategory,    setEditingCategory]     = useState<Category | null>(null);
  const [isManagingCats,     setIsManagingCats]      = useState(false);

  const openProductForm  = (product?: Product)   => { setEditingProduct(product ?? null);   setIsProductFormOpen(true);  };
  const closeProductForm = ()                      => { setEditingProduct(null);               setIsProductFormOpen(false); };

  const openCategoryForm  = (category?: Category) => { setEditingCategory(category ?? null); setIsCategoryFormOpen(true);  };
  const closeCategoryForm = ()                     => { setEditingCategory(null);              setIsCategoryFormOpen(false); };

  const handleProductSubmit = (product: Product) =>
    run(async () => {
      const { id, ...fields } = product;
      const saved = editingProduct
        ? toProduct(await api<Product>("/api/products", "PATCH", { id: editingProduct.id, ...fields }))
        : toProduct(await api<Product>("/api/products", "POST", fields));
      setProducts((prev) =>
        editingProduct ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev.filter((p) => p.id !== id)],
      );
      closeProductForm();
    });

  const handleCategorySubmit = (category: Category) =>
    run(async () => {
      const { id, ...fields } = category;
      const saved = editingCategory
        ? await api<Category>("/api/categories", "PATCH", { id: editingCategory.id, ...fields })
        : await api<Category>("/api/categories", "POST", fields);
      setCategories((prev) =>
        editingCategory ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev.filter((c) => c.id !== id), saved],
      );
      closeCategoryForm();
    });

  const deleteCategory = (id: string) => {
    if (!confirm("¿Estás seguro de eliminar esta categoría?")) return;
    void run(async () => {
      await api("/api/categories?id=" + encodeURIComponent(id), "DELETE");
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setProducts((prev) => prev.map((p) => (p.category_id === id ? { ...p, category_id: "" } : p)));
    });
  };

  const deleteProduct = (id: string) => {
    if (!confirm("¿Eliminar producto?")) return;
    void run(async () => {
      await api("/api/products?id=" + encodeURIComponent(id), "DELETE");
      setProducts((prev) => prev.filter((p) => p.id !== id));
    });
  };

  const toggleProductActive = (id: string) => {
    const current = products.find((p) => p.id === id);
    if (!current) return;
    void run(async () => {
      const saved = toProduct(await api<Product>("/api/products", "PATCH", { id, is_active: !current.is_active }));
      setProducts((prev) => prev.map((p) => (p.id === id ? saved : p)));
    });
  };

  // Guardado optimista: se cambia en pantalla y, si la API falla, se vuelve atrás y se muestra el error.
  const toggleVisibility = (id: string, key: "show_in_portal" | "show_in_site", next: boolean) => {
    const name = products.find((p) => p.id === id)?.name ?? "el producto";
    const where = key === "show_in_portal" ? "el portal" : "el sitio web";
    const setSaving = key === "show_in_portal" ? setSavingPortal : setSavingSite;
    setError(null);
    setProducts((prev) => prev.map((p) => (p.id === id ? { ...p, [key]: next } : p)));
    setSaving((prev) => new Set(prev).add(id));
    void api<Product & { category_id: string | null; price: number | string }>("/api/products", "PATCH", { id, [key]: next })
      .then((row) => {
        const saved = toProduct(row);
        setProducts((prev) => prev.map((p) => (p.id === id ? saved : p)));
      })
      .catch((e: unknown) => {
        setProducts((prev) => prev.map((p) => (p.id === id ? { ...p, [key]: !next } : p)));
        const reason = e instanceof Error ? e.message : "Error desconocido.";
        setError(`No se pudo ${next ? "mostrar" : "ocultar"} "${name}" en ${where}: ${reason}`);
      })
      .finally(() => {
        setSaving((prev) => {
          const copy = new Set(prev);
          copy.delete(id);
          return copy;
        });
      });
  };

  return (
    <div className="flex flex-col gap-3 relative px-2 md:px-6 py-2">

      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <h2 className="font-headline font-black text-base md:text-lg text-gray-800 tracking-tight">Catálogo</h2>
          <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Gestiona tu menú</p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Settings2 size={16} />}
              onClick={() => setIsManagingCats(true)}
            >
              Categorías
            </Button>
            <Button
              size="sm"
              leftIcon={<Plus size={16} />}
              onClick={() => openProductForm()}
            >
              Nuevo Producto
            </Button>
          </div>
        )}
      </header>

      {error && (
        <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 ">
          {error}
        </p>
      )}

      {site.error && (
        <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">
          No pudimos leer en qué carta está cada producto. {site.error}{" "}
          <button type="button" onClick={() => void site.reload()} className="underline">Volver a intentar</button>
        </p>
      )}

      {notice && (
        <p role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">{notice}</p>
      )}

      {/* Una sola barra de scroll (la del panel): buscador, filtros y acciones quedan pegados arriba. En celular solo el buscador. */}
      <div className="sm:sticky sm:-top-2 md:-top-3 sm:z-20 max-sm:contents sm:flex sm:flex-wrap sm:items-center sm:gap-2 sm:pb-2 sm:pt-4 md:pt-5 sm:bg-[var(--app-inset)]">
        <div className="relative w-full sm:w-72 max-sm:sticky max-sm:-top-2 max-sm:z-20 max-sm:bg-[var(--app-inset)] max-sm:pb-1 max-sm:pt-3">
          <Search size={16} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-gray-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar producto por nombre"
            aria-label="Buscar producto por nombre"
            className="w-full pl-10 pr-4 py-2 rounded-2xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/50 bg-transparent"
          />
        </div>

        <div role="group" aria-label="Filtrar productos" className="flex gap-1.5 flex-wrap">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 max-sm:py-2 rounded-full text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60 ${
                filter === f.id ? "bg-brand-orange text-white" : "neumorphic text-gray-600 hover:text-gray-800"
              }`}
            >
              {f.label} ({counts[f.id]})
            </button>
          ))}
        </div>

        {canEdit && (
          <VisibilityBulkBar
            compact
            selectedCount={shown.filter((p) => selected.has(p.id)).length}
            totalCount={shown.length}
            busy={bulkBusy}
            onSelectAll={() => setSelected(new Set(shown.map((p) => p.id)))}
            onClear={() => setSelected(new Set())}
            onApply={applyBulk}
            onApplyChannel={states ? applyChannelBulk : undefined}
          />
        )}
      </div>

      <div className="flex gap-8 relative">

        <div className="flex-1 flex flex-col gap-6 w-full min-w-0">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 sm:gap-4 pb-8 pr-1 content-start">
            {shown.length === 0 && (
              <div className="col-span-full flex flex-col items-start gap-3 text-sm text-gray-500">
                {query.trim() !== "" ? (
                  <>
                    <p>No hay productos que coincidan.</p>
                    <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                      Limpiar búsqueda
                    </Button>
                  </>
                ) : products.length === 0 ? (
                  <p>Todavía no hay productos cargados.</p>
                ) : (
                  <p>No hay productos en este filtro.</p>
                )}
              </div>
            )}
            {shown.map((product) => {
              const category = categories.find((c) => c.id === product.category_id);
              return (
                <div key={product.id} className="neumorphic p-3 rounded-2xl flex flex-col gap-2 relative group hover:-translate-y-0.5 transition-transform duration-300 min-w-0">
                  {canEdit && (
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-600">
                      <input type="checkbox" checked={selected.has(product.id)} onChange={() => toggleSelected(product.id)} aria-label={`Seleccionar ${product.name}`} />
                      Seleccionar
                    </label>
                  )}
                  <div className={`${product.image_url ? "aspect-[4/3]" : "aspect-[16/5]"} neumorphic-inset rounded-xl flex items-center justify-center overflow-hidden relative`}>
                    {product.image_url ? (
                      <NextImage src={product.image_url} alt={product.name} fill sizes="(min-width: 1280px) 20vw, (min-width: 640px) 33vw, 50vw" className="object-cover" />
                    ) : (
                      <ImageIcon size={20} className="text-gray-300" />
                    )}
                    <div className="absolute top-1.5 left-1.5 max-w-[calc(100%-0.75rem)] px-2 py-0.5 bg-white/90 backdrop-blur-sm rounded-full flex items-center gap-1.5 border border-white/50">
                      <Tag size={10} className="text-brand-orange shrink-0" />
                      <span className="text-2xs font-black text-gray-800 uppercase tracking-wider truncate">
                        {category?.name ?? "Sin Categoría"}
                      </span>
                    </div>
                  </div>

                  <div className="flex-1">
                    <div className="flex flex-col mb-1 gap-0.5">
                      <h3 className="font-headline font-bold text-sm text-gray-800 leading-tight line-clamp-2">{product.name}</h3>
                      <span className="font-headline font-black text-brand-orange text-sm whitespace-nowrap">${product.price.toLocaleString("es-AR")}</span>
                    </div>
                    <p className="text-gray-500 text-xs font-medium line-clamp-2">{product.description}</p>
                  </div>

                  {states && !(states[product.id]?.kind === "promotion" || (states[product.id]?.kind !== "product" && isComboLike(product, category?.name))) ? (
                    <SiteChannelSwitches
                      name={product.name}
                      state={states[product.id]}
                      disabled={!canEdit || savingChannel.has(product.id)}
                      saving={savingChannel.has(product.id)}
                      onToggle={(channel, on) => toggleChannel(product, channel, on)}
                      onAdd={() => setAdding(product)}
                    />
                  ) : (
                      <div title={product.show_in_site === false ? "Oculto en el sitio de la pizzería." : undefined}>
                      <Switch
                        checked={product.show_in_site !== false}
                        onChange={(next) => toggleVisibility(product.id, "show_in_site", next)}
                        disabled={savingSite.has(product.id) || !canEdit}
                        label="Sitio web"
                        aria-label={`Mostrar en el sitio web: ${product.name}`}
                      />
                      </div>
                  )}

                  <div title={product.show_in_portal === false ? "Oculto: el cliente no lo ve." : product.is_active ? undefined : "Inactivo: no se ve aunque esté prendido."}>
                  <Switch
                    checked={product.show_in_portal !== false}
                    onChange={(next) => toggleVisibility(product.id, "show_in_portal", next)}
                    disabled={savingPortal.has(product.id) || !canEdit}
                    label="Portal"
                    aria-label={`Mostrar en el portal: ${product.name}`}
                  />
                  </div>

                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-200/50">
                    <button
                      onClick={() => toggleProductActive(product.id)}
                      disabled={product.fudo_id != null || !canEdit}
                      title={product.fudo_id != null ? "La disponibilidad la define Fudo" : undefined}
                      aria-label={product.is_active ? "Desactivar producto" : "Activar producto"}
                      className="min-h-11 lg:min-h-0 transition-opacity hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60 rounded-full"
                    >
                      {product.is_active ? (
                        <span title="Activo" className="flex items-center gap-1.5 text-2xs font-bold text-gray-500 px-1">
                          <span className="w-2 h-2 rounded-full bg-brand-green" aria-hidden />
                          <span className="sr-only">Activo</span>
                        </span>
                      ) : (
                      <Badge
                        tone="red"
                        icon={
                          <span className="w-2 h-2 rounded-full bg-red-500" />
                        }
                      >
                        Inactivo
                      </Badge>
                      )}
                    </button>

                    {canEdit && (
                      <div className="flex gap-3 sm:gap-2">
                        <Button
                          variant="icon"
                          size="sm"
                          className="min-w-10 min-h-10 sm:min-w-0 sm:min-h-0"
                          aria-label={`Editar ${product.name}`}
                          onClick={() => openProductForm(product)}
                        >
                          <Edit2 size={14} />
                        </Button>
                        <Button
                          variant="icon"
                          size="sm"
                          aria-label={`Eliminar ${product.name}`}
                          onClick={() => deleteProduct(product.id)}
                          disabled={product.fudo_id != null}
                          className="min-w-10 min-h-10 sm:min-w-0 sm:min-h-0 hover:text-red-500"
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {isProductFormOpen && (
          <ProductForm
            editingProduct={editingProduct}
            categories={categories}
            onClose={closeProductForm}
            onSubmit={handleProductSubmit}
            onCreateCategory={() => openCategoryForm()}
            siteOnCard={editingProduct !== null && states?.[editingProduct.id]?.kind === "product"}
          />
        )}
      </div>

      {adding && (
        <AddToSiteModal
          product={adding}
          categoryName={categoryNameOf.get(adding.category_id)}
          sections={site.sections}
          onClose={() => setAdding(null)}
          onAdd={async (sectionId, channels) => {
            if (adding.show_in_site === false) {
              const saved = toProduct(await api<Product>("/api/products", "PATCH", { id: adding.id, show_in_site: true }));
              setProducts((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
            }
            await site.create(adding.id, sectionId, channels);
            setNotice(`Listo. «${adding.name}» ya está en ${channels.map((c) => SITE_CHANNEL_LABEL[c]).join(" y ")}.`);
            setAdding(null);
          }}
        />
      )}

      {isManagingCats && (
        <ManageCategoriesModal
          categories={categories}
          products={products}
          onClose={() => setIsManagingCats(false)}
          onAdd={() => openCategoryForm()}
          onEdit={openCategoryForm}
          onDelete={deleteCategory}
        />
      )}

      {isCategoryFormOpen && (
        <CategoryFormModal
          editingCategory={editingCategory}
          onClose={closeCategoryForm}
          onSubmit={handleCategorySubmit}
        />
      )}
    </div>
  );
}
