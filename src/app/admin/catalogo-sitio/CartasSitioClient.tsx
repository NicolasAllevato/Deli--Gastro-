"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Loader2, RefreshCw, Search } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/orders";
import { canAccessPath } from "@/lib/auth/permissions";
import { filterCarta, type Carta, type CartaChannel, type CartaRow, type StateFilter } from "@/lib/gambeta/cartas";
import { vincularSitioHref } from "@/lib/gambeta/producto-enlace";
import { useAdminAccess } from "../_components/AdminAccess";
import { CartaRowModal, StateBadge, type RowSelection } from "./CartaRowModal";

type Cartas = Record<CartaChannel, Carta>;
type Loaded = { ok: true; cartas: Cartas } | { ok: false; error: string };

const TABS: ReadonlyArray<{ id: CartaChannel; label: string }> = [
  { id: "salon", label: "Salón" },
  { id: "delivery", label: "Delivery" },
  { id: "promos", label: "Promos" },
];

const FILTERS: ReadonlyArray<{ id: StateFilter; label: string }> = [
  { id: "all", label: "Todos los estados" },
  { id: "linked", label: "Vinculados y al día" },
  { id: "different", label: "Precio distinto a Fudo" },
  { id: "unlinked", label: "Sin vincular" },
  { id: "inactive", label: "Inactivos en Fudo" },
  { id: "no_price", label: "Sin precio en esta carta" },
  { id: "conflict", label: "Vínculo duplicado" },
];

const th = "px-4 py-3 text-[11px] font-bold uppercase tracking-widest";

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="neumorphic rounded-xl px-4 py-3">
      <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500">{label}</p>
      <p className={cn("text-2xl font-black font-headline text-gray-800", tone)}>{value}</p>
    </div>
  );
}

function Detail({ row, canLink, siteId, promo }: { row: CartaRow; canLink: boolean; siteId: string; promo: boolean }) {
  if (row.state === "unlinked") {
    return canLink ? (
      <Link href={vincularSitioHref({ kind: promo ? "promotion" : "product", siteId, variantId: row.variantId })} className="text-xs font-bold text-brand-orange underline">Vincular en Configuración → Sitio web</Link>
    ) : (
      <span className="text-xs text-gray-500">Sin producto de Fudo asociado</span>
    );
  }
  return (
    <span className="text-xs text-gray-600">
      {row.fudoName} · {formatMoney(row.fudoPrice ?? 0)}
    </span>
  );
}

export default function CartasSitioClient() {
  const [data, setData] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<CartaChannel>("salon");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StateFilter>("all");
  const access = useAdminAccess();
  const canLink = canAccessPath(access, "/admin/sitio");
  const canProductos = canAccessPath(access, "/admin/productos");
  const [selection, setSelection] = useState<RowSelection | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/catalogo-sitio", { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; cartas?: Cartas | null } | null;
      if (res.ok && json?.ok && json.cartas) setData({ ok: true, cartas: json.cartas });
      else setData({ ok: false, error: json?.error ?? "No se pudo leer las cartas del sitio." });
    } catch {
      setData({ ok: false, error: "No se pudo conectar con el servidor." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial (mismo patrón que /admin/informes)
    void load();
  }, [load]);

  const carta = data?.ok ? data.cartas[tab] : null;
  const groups = useMemo(() => (carta ? filterCarta(carta, query, filter) : []), [carta, query, filter]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Cartas del sitio</h2>
          <p className="text-sm text-gray-500 max-w-2xl">
            Lo que se ve hoy en la-gambeta.com. Los precios y si un producto está activo salen siempre de Fudo: esta pantalla solo los compara, no edita nada.
            {" "}En qué carta aparece cada producto lo decide su categoría del sitio (salón, delivery o ambos). Mostrar en el portal es aparte: solo afecta a pedidos.la-gambeta.com.
            {canLink && (
              <> La sincronización se maneja en <Link href="/admin/sitio" className="font-bold underline">Configuración → Sitio web</Link>.</>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Actualizar las cartas del sitio"
          className="neumorphic neumorphic-hover inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-gray-700 disabled:opacity-60"
        >
          {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
          Actualizar
        </button>
      </header>

      <div role="tablist" aria-label="Carta del sitio" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "px-4 py-2 rounded-full text-xs font-bold transition-all",
              tab === t.id ? "bg-brand-orange text-white" : "neumorphic text-gray-600 neumorphic-hover",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && !data && <p className="text-sm text-gray-500" role="status">Leyendo el sitio…</p>}

      {data && !data.ok && (
        <div role="alert" className="neumorphic rounded-2xl p-6 flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-500" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold text-gray-800">No se pudo leer la carta del sitio</p>
            <p className="text-sm text-gray-600">{data.error}</p>
          </div>
        </div>
      )}

      {carta && (
        <>
          <section aria-label={`Resumen de la carta ${TABS.find((t) => t.id === tab)?.label ?? ""}`} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Productos" value={carta.summary.products} />
            <Stat label="Vinculados al día" value={carta.summary.linked} />
            <Stat label="Con diferencias" value={carta.summary.different + carta.summary.inactive} />
            <Stat label="Sin vincular" value={carta.summary.unlinked} />
            <Stat label="Sin precio acá" value={carta.summary.no_price} />
            <Stat label="Ocultos en el sitio" value={carta.summary.hidden} />
          </section>

          <div className="flex flex-wrap gap-3">
            <label className="relative block min-w-[220px] flex-1">
              <span className="sr-only">Buscar en la carta</span>
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar producto, variante o categoría"
                className="neumorphic-inset w-full rounded-xl py-2.5 pl-9 pr-3 text-sm text-gray-700 outline-none"
              />
            </label>
            <label className="block">
              <span className="sr-only">Filtrar por estado</span>
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value as StateFilter)}
                className="neumorphic-inset rounded-xl px-3 py-2.5 text-sm text-gray-700 outline-none"
              >
                {FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
          </div>

          {groups.length === 0 ? (
            <div className="neumorphic rounded-2xl p-10 text-center">
              <p className="text-sm font-medium text-gray-500">
                {carta.groups.length === 0 ? "El sitio no tiene productos en esta carta." : "Ningún producto coincide con la búsqueda o el filtro."}
              </p>
            </div>
          ) : (
            groups.map((g) => (
              <section key={g.id} className="neumorphic rounded-2xl overflow-hidden" aria-labelledby={`cat-${g.id}`}>
                <div className="border-b border-gray-200 px-4 py-3">
                  <h2 id={`cat-${g.id}`} className="font-headline text-base font-black text-gray-800">{g.name}</h2>
                  {g.subtitle && <p className="text-xs text-gray-500">{g.subtitle}</p>}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-gray-200 text-gray-500">
                        <th scope="col" className={th}>Producto</th>
                        <th scope="col" className={th}>Variante</th>
                        <th scope="col" className={cn(th, "text-right")}>Precio en el sitio</th>
                        <th scope="col" className={th}>Estado</th>
                        <th scope="col" className={th}>En Fudo</th>
                      </tr>
                    </thead>
                    <tbody className="text-gray-700">
                      {g.items.flatMap((item) =>
                        item.rows.map((row, i) => {
                          const open = () => setSelection({ channel: tab, item, row });
                          const describe = `Ver detalle de ${item.name}${row.label ? `, ${row.label}` : ""}`;
                          return (
                            <tr
                              key={row.key}
                              className="cursor-pointer border-b border-gray-100 hover:bg-black/5"
                              onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button")) open(); }}
                            >
                              <td className="px-4 py-3 text-sm font-bold text-gray-800">
                                {i === 0 ? (
                                  <>
                                    <button type="button" onClick={open} aria-label={describe} className="text-left font-bold underline-offset-2 hover:underline">{item.name}</button>
                                    {item.channelLabel && <span className="ml-2 text-[11px] font-medium text-gray-500">{item.channelLabel}</span>}
                                  </>
                                ) : null}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600">
                                {row.label ? (
                                  <button type="button" onClick={open} aria-label={describe} className="text-left underline-offset-2 hover:underline">{row.label}</button>
                                ) : "—"}
                              </td>
                              <td className="px-4 py-3 text-right text-sm font-bold tabular-nums">
                                {row.sitePrice === null ? <span className="font-medium text-gray-400">Sin precio</span> : formatMoney(row.sitePrice)}
                              </td>
                              <td className="px-4 py-3"><StateBadge row={row} /></td>
                              <td className="px-4 py-3"><Detail row={row} canLink={canLink} siteId={item.id} promo={tab === "promos"} /></td>
                            </tr>
                          );
                        }),
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            ))
          )}
        </>
      )}

      <CartaRowModal selection={selection} onClose={() => setSelection(null)} canSitio={canLink} canProductos={canProductos} />
    </div>
  );
}

